"use strict";
// Un null o false entre los hijos no se pinta nunca como texto «null» (append/replaceChildren lo convierten en texto)
for (const P_ of [Element.prototype, DocumentFragment.prototype]) for (const m of ["append", "prepend", "replaceChildren"]) {
  const o = P_[m]; if (o) P_[m] = function (...a) { return o.apply(this, a.filter((x) => x != null && x !== false)); };
}
/* Salud — interfaz web. Sin dependencias ni compilación. */

// ---------------------------------------------------------------- utilidades
const $ = (s, el = document) => el.querySelector(s);
function h(tag, attrs, ...kids) {
  const el = document.createElement(tag);
  // Sin autocompletar del navegador (la barra de contraseñas/direcciones de Google tapa parte de la pantalla sobre el teclado)
  if (tag === "input" || tag === "textarea") { el.setAttribute("autocomplete", "off"); el.setAttribute("autocorrect", "off"); }
  if (attrs) for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else if (k === "class") el.className = v;
    else if (k === "style" && typeof v === "object") { for (const [sk, sv] of Object.entries(v)) { if (sk.startsWith("--")) el.style.setProperty(sk, sv); else el.style[sk] = sv; } }
    else if (k === "html") el.innerHTML = v;
    else if (k in el && k !== "list" && k !== "type") { try { el[k] = v; } catch (e) { el.setAttribute(k, v); } }
    else el.setAttribute(k, v === true ? "" : v);
  }
  for (const k of kids.flat(Infinity)) {
    if (k == null || k === false) continue;
    el.append(k.nodeType ? k : document.createTextNode(String(k)));
  }
  return el;
}
const NF = {};
function fmt(x, nd = 0) {
  if (x == null || Number.isNaN(x)) return "?";
  const key = nd;
  NF[key] = NF[key] || new Intl.NumberFormat("es-ES", { maximumFractionDigits: nd, minimumFractionDigits: 0, useGrouping: "always" });
  return NF[key].format(x);
}
const kgf = (x) => x == null || Number.isNaN(x) ? "?" : Number(x).toLocaleString("es-ES", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const signedKg = (x) => x == null ? "—" : (x > 0 ? "+" : x < 0 ? "−" : "") + kgf(Math.abs(x));
const signed = (x, nd = 0) => x == null ? "—" : (x > 0 ? "+" : x < 0 ? "−" : "") + fmt(Math.abs(x), nd);
const parseNum = (v) => { if (v == null) return null; v = String(v).trim().replace(",", "."); if (v === "") return null; const n = Number(v); return Number.isFinite(n) ? n : NaN; };
const pad = (n) => String(n).padStart(2, "0");
const isoLocal = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const todayISO = () => isoLocal(new Date());
const nowHM = () => { const d = new Date(); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; };
const addDays = (iso, n) => { const [y, m, d] = iso.split("-").map(Number); return isoLocal(new Date(y, m - 1, d + n)); };
const dateLabel = (iso, opts = { weekday: "long", day: "numeric", month: "short" }) => { const [y, m, d] = iso.split("-").map(Number); return new Date(y, m - 1, d).toLocaleDateString("es-ES", opts); };
const norm = (s) => (s || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
// Nombre que se ve en las listas: «Cerveza (Cruzcampo)» (lo calcula el servidor); al buscar cuenta también la marca
const dname = (f) => (f && (f.display || f.name)) || "";
const foodText = (f) => norm([f.name, f.original_name, f.brand, f.notes].filter(Boolean).join(" "));  // la descripción también se busca
const FIELDS = ["kcal", "protein_g", "carbs_g", "fat_g"];
const MEALS = [["desayuno", "Desayuno"], ["almuerzo", "Almuerzo"], ["merienda", "Merienda"], ["cena", "Cena"], ["otro", "Otro"]];
// Lo que no viene de una etiqueta o del histórico es «Aprox.» (aproximado, estimación de comida fuera o sin datos oficiales)
// Los valores son de la etiqueta (a mano o de Open Food Facts) o estimados; los estados antiguos cuentan como estimados
const QUAL = { etiqueta: "Etiqueta", historico: "Estimación", provisional: "Estimación", estimacion: "Estimación", pendiente: "Estimación" };
const QORDER = ["etiqueta", "historico", "provisional", "estimacion", "pendiente"];
const ACT_TYPES = [["fuerza", "Fuerza"], ["calistenia", "Calistenia"], ["hyrox", "HYROX"], ["carrera", "Carrera"], ["bici", "Bici"], ["natacion", "Natación"], ["caminata", "Caminata"], ["otro", "Otro"]];
const STEP_TYPES = ["carrera", "hyrox", "caminata"];
const INTENS = ["suave", "normal", "dura", "muy dura"];
const CAT_HUE = { cereales: 38, carnes: 14, "lácteos": 212, bebidas: 186, alcohol: 280, conservas: 200, embutidos: 355, snacks: 48, suplementos: 245, legumbres: 120, dulces: 28, receta: 158, habitual: 158 };

function defaultMeal() {
  const hr = new Date().getHours();
  return hr < 11 ? "desayuno" : hr < 16 ? "almuerzo" : hr < 19 ? "merienda" : hr < 23 ? "cena" : "otro";
}
function scaleN(per, q) { const o = { missing: [...(per.missing || [])] }; for (const f of FIELDS) o[f] = per[f] == null ? null : per[f] * q; return o; }
function sumN(list) {
  const t = { kcal: 0, protein_g: 0, carbs_g: 0, fat_g: 0, missing: [] }; const m = new Set();
  for (const n of list) for (const f of FIELDS) { if (n[f] == null) m.add(f); else t[f] += n[f]; (n.missing || []).forEach((x) => m.add(x)); }
  t.missing = FIELDS.filter((f) => m.has(f)); return t;
}
const v = (n, f, nd = 0) => n[f] == null ? "?" : fmt(n[f], nd);

// ------------------------------------------------------------------- API
async function api(method, path, body) {
  const r = await fetch(path, { method, headers: body ? { "Content-Type": "application/json" } : {}, body: body ? JSON.stringify(body) : undefined });
  let data = null; try { data = await r.json(); } catch (e) { /* vacío */ }
  if (r.status === 401 && data && data.login) { location.href = "/login"; throw new Error("Inicia sesión"); }
  if (!r.ok) { const err = new Error((data && data.error) || `Error ${r.status}`); err.status = r.status; throw err; }
  return data;
}
async function act(fn, okMsg) {
  try { const r = await fn(); if (okMsg) toast(okMsg); await refresh(); return r; }
  catch (e) { toast(e.message, { error: true }); throw e; }
}

// ----------------------------------------------------------------- estado
const S = { view: "hoy", date: todayISO(), day: null, catalog: null, rev: null, progress: null, libFilter: null, libQuery: "", progDays: 30, evoGran: "mes", evoOff: 0, evoFirst: null, energyOpen: false, sheetOpen: 0, pendingRefresh: false };

// Fotos que el servidor está descargando (de Open Food Facts): hasta que llegan, en su sitio sale un cargando
const PH_LOADING = "__cargando__";
async function loadCatalog() {
  S.catalog = await api("GET", "/api/catalog?all=1");
  for (const id of [...(S.photoPending || [])]) {
    const f = (S.catalog.foods || []).find((x) => x.id === id);
    if (f && !f.image) f.image = PH_LOADING; else S.photoPending.delete(id);
  }
}
const phLoading = (lg) => h("div", { class: "ph-load" + (lg ? " lg" : "") }, h("i", { class: "spin" }));
async function loadDay() {
  let st = await api("GET", "/api/state?date=" + S.date);
  // Al entrar sin fecha: si hoy aún no tiene nada y queda un día anterior sin cerrar, se abre ese (el de anoche, normalmente)
  if (S.autoDay) {
    const od = st.open_days || [], want = od.length && !st.today_entry_count ? od[od.length - 1] : st.today;
    if (want !== st.date) { S.date = want; st = await api("GET", "/api/state?date=" + want); }
    st.autoDate = st.date;
    // Se abre otro día: queda en la URL (#/day/…) y ya no salta solo a hoy después
    if (st.date !== st.today) { S.autoDay = false; if (/^#\/(today|hoy)\b/.test(location.hash) || !location.hash) history.replaceState(history.state, "", "#/day/" + st.date); }
  }
  S.day = st; S.rev = st.rev;
}
async function refresh() {
  if (S.view === "hoy") await Promise.all([loadDay(), loadCatalog()]);
  else if (S.view === "biblioteca") await loadCatalog();
  else if (S.view === "entreno") {
    [S.training] = await Promise.all([api("GET", "/api/workouts?limit=5000"), loadBodyMeta()]);
  }
  else if (S.view === "progreso") {
    // Si algo cambió en la BD (rev distinta), lo guardado de todos los periodos ya no vale
    const rv = (await api("GET", "/api/rev")).rev;
    if (rv !== PROG.rev) { PROG.rev = rv; PROG.data = {}; PROG.wait = {}; PROG.st = null; S.evoStale = { ...(S.evoStale || {}), ...(S.evoCache || {}) }; S.evoCache = {}; }  // lo viejo se sigue enseñando hasta que llega lo nuevo
    [S.progress] = await Promise.all([progLoad(evoR()).then((v) => v.progress), S.catalog ? null : loadCatalog().catch(() => {})]);  // el catálogo: para la tarjeta Ciclo (la píldora)
    if (S.progress.first) S.evoFirst = S.progress.first;
  }
  const r = await api("GET", "/api/rev"); S.rev = r.rev;
  render();
  if (S.view === "progreso") progPrefetch();
}
// Evolución: el periodo como en Entreno (una semana, un mes o un año concretos, con ‹ › y calendario, o todo).
// R: { k, gran, off, from, to, days, label, per } (periodRange de Entreno + la clave y el texto «en noviembre»…)
function evoR(gran = S.evoGran, off = S.evoOff) {
  const R = periodRange(gran, off, { first: S.evoFirst || addDays(todayISO(), -365 * 3) });
  R.k = gran + ":" + off;
  const mes = dateLabel(R.from, { month: "long" });
  R.per = gran === "semana" ? (off === 0 ? "esta semana" : off === -1 ? "la semana pasada" : "esa semana") : gran === "mes" ? "en " + mes : gran === "año" ? "en " + R.from.slice(0, 4) : "en total";
  return R;
}
// Los datos de cada periodo se guardan en memoria: cambiar es instantáneo si ya está. Primero el que ves; en segundo plano,
// los otros tipos (semana, mes, año, todo) y el anterior del que ves. Si cambias a uno que aún carga, espera a ese.
// Caducan a los 5 min (al volver a Evolución se recargan) o en cuanto cambia algo en la BD.
const PROG = { data: {}, wait: {}, rev: null, TTL: 5 * 60 * 1000 };
function progLoad(R) {
  const k = R.k, c = PROG.data[k];
  if (c && Date.now() - c.t < PROG.TTL) return Promise.resolve(c);
  if (PROG.wait[k]) return PROG.wait[k];
  const opt = (u) => api("GET", u).catch(() => null), q = `dias=${R.days}&hasta=${R.to}`;
  PROG.st ||= opt("/api/state?date=" + todayISO());  // el día de hoy (para los récords de pasos), uno para todos los periodos
  const pr = Promise.all([api("GET", `/api/progress?days=${R.days}&hasta=${R.to}&weeks=12`), opt("/api/sleep?" + q), opt("/api/fc?" + q), opt("/api/recuperacion?" + q),
    opt(`/api/pasos/stats?date=${R.to}&periodo=${R.gran}`), PROG.st])
    .then(([progress, sleep, fc, rec, pasos, st]) => {
      const v = { t: Date.now(), R, progress, sleep, fc, rec, pasos, st }; PROG.data[k] = v;
      const C = (S.evoCache ||= {}); C["sleep" + k] = sleep; C["fc" + k] = fc; C["rec" + k] = rec;
      return v;
    }).finally(() => { delete PROG.wait[k]; });
  return (PROG.wait[k] = pr);
}
function progPrefetch() {
  for (const g of ["mes", "semana", "año", "todo"]) progLoad(evoR(g, 0)).catch(() => {});
  if (S.evoGran !== "todo") progLoad(evoR(S.evoGran, S.evoOff - 1)).catch(() => {});
}
// Línea del periodo (la misma en Evolución, en Entreno y dentro de las fichas): ‹ 📅 Noviembre de 2026 › como el día en Hoy y,
// a la derecha, «Ir al actual» si no lo es y el tipo (semana, mes, año, todo). onGran null = sin desplegable (fichas).
function periodLine(R, o) {
  const t = todayISO(), toOff = (v) => {  // el día elegido en el calendario → cuántos periodos hacia atrás
    if (R.gran === "semana") return Math.round(daysBetween(mondayOf(t), mondayOf(v)) / 7);
    const [y, m] = v.split("-").map(Number), [ty, tm] = t.split("-").map(Number);
    return R.gran === "mes" ? (y - ty) * 12 + (m - tm) : y - ty; };
  const typ = R.gran === "semana" ? "date" : "month";
  const dp = R.all ? null : h("input", { type: typ, class: "dh-pick", max: typ === "date" ? t : t.slice(0, 7), value: typ === "date" ? R.to : R.from.slice(0, 7), "aria-label": "Elegir",
    onchange: (e) => { let v = e.target.value; if (!v) return; if (v.length === 7) v += "-01"; if (v > t) return; o.onMove(Math.min(0, toOff(v))); } });
  const gsel = o.onGran ? h("select", { class: "pg-sel", "aria-label": "Periodo" }, GRANS.map(([k, l]) => h("option", { value: k, selected: R.gran === k }, l))) : null;
  if (gsel) gsel.addEventListener("change", () => o.onGran(gsel.value));
  return h("div", { class: "pline" + (o.cls ? " " + o.cls : "") },
    R.all ? null : h("button", { class: "icon-btn", disabled: !R.canPrev, onclick: () => o.onMove(R.off - 1), title: "Anterior" }, icon("left")),
    dp ? h("button", { class: "dh-cal icon-btn", title: "Elegir en el calendario", onclick: () => { try { dp.showPicker(); } catch (_) { dp.focus(); dp.click(); } } }, icon("cal"), dp) : null,
    h("div", { class: "pl-c" }, h("b", null, R.all ? "Todo" : plLabel(R)), o.sub ? h("span", null, o.sub) : null),
    R.all ? null : h("button", { class: "icon-btn", disabled: !R.canNext, onclick: () => o.onMove(R.off + 1), title: "Siguiente" }, icon("right")),
    h("span", { class: "grow" }),
    !R.all && R.off !== 0 && !o.noCur ? h("button", { class: "btn ghost sm", onclick: () => o.onMove(0) }, R.gran === "semana" ? "Esta semana" : R.gran === "mes" ? "Este mes" : "Este año") : null,
    gsel, o.extra || null);
}
// En la línea, el mes abreviado («Dic 2026») para que quepa en móviles estrechos
// y las semanas lejanas por sus días («9–15 nov»)
const monS = (d) => new Date(d + "T12:00").toLocaleDateString("es-ES", { month: "short" }).replace(".", "");
const plLabel = (R) => R.gran === "mes" ? cap1(monS(R.from)) + " " + R.from.slice(0, 4)
  : R.gran === "semana" && R.off < -1 ? (R.from.slice(5, 7) === R.end.slice(5, 7) ? `${+R.from.slice(8)}–${+R.end.slice(8)} ${monS(R.end)}` : `${+R.from.slice(8)} ${monS(R.from)} – ${+R.end.slice(8)} ${monS(R.end)}`)
  : R.gran === "semana" && R.off === -1 ? "Semana pasada" : R.label;
const perSub = (R) => R.gran === "semana" && R.off < -1 ? `hace ${-R.off} semanas` : R.all ? `desde ${dateLabel(R.from, { day: "numeric", month: "short", year: "numeric" })}` : R.to < R.end ? `día ${daysBetween(R.from, R.to) + 1} de ${daysBetween(R.from, R.end) + 1}` : `${dateLabel(R.from, { day: "numeric", month: "short" })} – ${dateLabel(R.end, { day: "numeric", month: "short" })}`;
// La web vigila la revisión de la BD: cambios hechos desde el chat aparecen solos.
setInterval(async () => {
  if (document.hidden) return;
  try {
    const r = await api("GET", "/api/rev");
    if (S.rev != null && r.rev !== S.rev) { if (S.sheetOpen) S.pendingRefresh = true; else await refresh(); }
  } catch (e) { /* servidor parado */ }
}, 4000);
document.addEventListener("visibilitychange", () => { if (!document.hidden && !S.sheetOpen) refresh().catch(() => {}); });

// ------------------------------------------------------------------ router
const VIEW_OF = { today: "hoy", day: "hoy", dia: "hoy", training: "entreno", food: "biblioteca", comida: "biblioteca", progress: "progreso", profile: "perfil", perfil: "perfil" };
function route() {
  [...OPEN_SHEETS].forEach((c) => c());
  const parts = location.hash.replace(/^#\/?/, "").split("/");
  // Direcciones en inglés: #/today (hoy) · #/day/AAAA-MM-DD (otro día) · #/training · #/food · #/progress.
  // Las antiguas en español (#/hoy, #/hoy/AAAA-MM-DD, #/dia/…, #/entreno, #/comida, #/biblioteca, #/progreso) siguen valiendo.
  const alias = VIEW_OF;
  S.view = alias[parts[0]] || (["hoy", "entreno", "biblioteca", "progreso"].includes(parts[0]) ? parts[0] : "hoy");
  if (S.view === "perfil" && matchMedia("(min-width: 900px)").matches) { S.view = "hoy"; history.replaceState(history.state, "", "#/today"); }  // en el ordenador, la cuenta está en la barra lateral
  const EN = { hoy: "today", entreno: "training", biblioteca: "food", comida: "food", progreso: "progress" };
  if (EN[parts[0]] && !parts[1]) history.replaceState(history.state, "", "#/" + EN[parts[0]]);
  if (S.view === "hoy") {
    const d = /^\d{4}-\d{2}-\d{2}$/.test(parts[1] || "") ? parts[1] : null;
    if (d && d >= todayISO()) { history.replaceState(history.state, "", "#/today"); S.noAuto = true; }
    else if (d && parts[0] !== "day") history.replaceState(history.state, "", "#/day/" + d);
    const exact = d && d < todayISO();
    // Al entrar en #/today a secas se puede abrir el día de anoche sin cerrar; si se llega con las flechas, es hoy
    S.autoDay = !exact && !S.noAuto; S.noAuto = false;
    S.date = exact ? d : S.autoDay && S.day && S.day.autoDate ? S.day.autoDate : todayISO();
  }
  document.querySelectorAll("#tabs a").forEach((a) => a.classList.toggle("on", a.dataset.v === S.view));
  $("#view").classList.toggle("wide", S.view !== "hoy");
  // Cambio de pestaña al instante: lo que ya tenemos (y se actualiza detrás) o un esqueleto de carga, nunca la pestaña anterior
  const cached = S.view === "perfil" || (S.view === "hoy" && S.day && S.day.date === S.date) || (S.view === "biblioteca" && S.catalog) || (S.view === "entreno" && S.training) || (S.view === "progreso" && S.progress);
  if (cached) render(); else $("#view").replaceChildren(skeleton(S.view));
  refresh().catch((e) => { $("#view").replaceChildren(h("div", { class: "card panel" }, h("h3", null, "No se puede conectar con el servidor"), h("div", { class: "muted" }, e.message))); });
}
let lastView = null;
window.addEventListener("hashchange", () => { const v0 = VIEW_OF[location.hash.split("/")[1]] || location.hash.split("/")[1] || "hoy"; if (v0 !== lastView) window.scrollTo(0, 0); lastView = v0; route(); });
// No se puede ir a días que aún no han llegado
const goDay = (d) => { const t = (S.day && S.day.today) || todayISO(); if (d > t) return; const to = d >= t ? "#/today" : "#/day/" + d; if (d >= t) S.noAuto = true; histIdle(() => { if (location.hash === to) route(); else location.hash = to; }); };

function skeleton(view) {
  const b = (hh, extra = {}) => h("div", { class: "sk", style: Object.assign({ height: hh + "px" }, extra) });
  const grid = (n, hh) => h("div", { class: "sk-grid" }, Array.from({ length: n }, () => b(hh)));
  return h("div", { class: "sk-wrap", "aria-busy": "true" },
    view === "hoy" ? [b(36, { width: "40%" }), b(330), grid(3, 90), b(120), b(120)]
      : view === "biblioteca" ? [b(42), b(34, { width: "70%" }), grid(4, 210), grid(4, 210)]
        : [b(36, { width: "30%" }), grid(4, 92), b(220), grid(2, 160)]);
}

function render() {
  const root = $("#view");
  if (S.view === "hoy") root.replaceChildren(viewHoy());
  else if (S.view === "biblioteca") root.replaceChildren(viewLibrary());
  else if (S.view === "entreno") root.replaceChildren(viewTraining());
  else if (S.view === "perfil") root.replaceChildren(viewProfile());
  else root.replaceChildren(viewProgress());
}

// ------------------------------------------------------------------- toast
let toastT;
// Mientras se comprueba en silencio si un formulario ha cambiado, sus avisos («Pon la cantidad») no salen
let QUIET = 0;
const quiet = (fn) => { QUIET++; try { return fn(); } catch (e) { return null; } finally { QUIET--; } };
// «Aceptar» mientras no cambies nada (cierra sin guardar); al cambiar algo, el botón pasa a «Guardar»
function acceptBtn(btn, root, getVal, saveLabel) {
  const snap = quiet(() => JSON.stringify(getVal()));
  const changed = () => quiet(() => JSON.stringify(getVal())) !== snap;
  const upd = () => { btn.textContent = changed() ? saveLabel() : "Aceptar"; };
  for (const ev of ["input", "change", "click"]) root.addEventListener(ev, () => setTimeout(upd, 0));
  upd();
  return { changed, upd };
}
function toast(msg, opts = {}) {
  if (QUIET) return;
  const el = $("#toast");
  el.replaceChildren(...[h("span", null, msg), opts.undo ? h("button", { onclick: () => { el.classList.remove("on"); opts.undo(); } }, "Deshacer") : null].filter(Boolean));
  el.className = "toast on" + (opts.error ? " err" : "");
  clearTimeout(toastT); toastT = setTimeout(() => el.classList.remove("on"), opts.undo ? 6000 : 2600);
}

// ------------------------------------------------------------------- sheets
const OPEN_SHEETS = new Set();
const SHEET_STACK = [];  // modales abiertos, de abajo arriba
let LAST_SHEET = null;  // para no abrir dos veces el mismo modal con varios clics seguidos
// Abre algo asíncrono una sola vez aunque se pulse varias veces mientras carga.
const OPENING = new Set();
async function onceOpen(key, fn) {
  if (OPENING.has(key)) return;
  OPENING.add(key);
  try { return await fn(); } finally { setTimeout(() => OPENING.delete(key), 250); }
}
// Teclado del móvil: las hojas se quedan en la parte visible (encima del teclado) también donde el navegador no redimensiona
if (window.visualViewport) {
  const vv = window.visualViewport, root = document.documentElement;
  const upd = () => { root.style.setProperty("--vvh", vv.height + "px"); root.style.setProperty("--vvt", vv.offsetTop + "px"); };
  vv.addEventListener("resize", upd); vv.addEventListener("scroll", upd); upd();
}
// Botón «atrás» del móvil o del navegador: cierra la hoja de arriba (cada hoja abierta es un paso en el historial).
// Al cerrarla con la X se quita ese paso; lo que navegue justo después espera a que el historial termine.
let POP_SKIP = 0; const POP_Q = [];
const histIdle = (fn) => { if (POP_SKIP) POP_Q.push(fn); else fn(); };
window.addEventListener("popstate", () => {
  if (POP_SKIP) { POP_SKIP--; if (!POP_SKIP) POP_Q.splice(0).forEach((f) => f()); return; }
  const top = SHEET_STACK[SHEET_STACK.length - 1];
  if (top && top.pop) top.pop();
});
// Doble toque: un botón de acción (Guardar, Añadir, Marcar…) no hace lo mismo dos veces seguidas
document.addEventListener("click", (e) => {
  const b = e.target && e.target.closest ? e.target.closest("button.btn.primary, .sheet-f button.btn, button.rm-ok, .dlg button") : null;
  if (!b) return;
  const now = Date.now();
  if (b._tapAt && now - b._tapAt < 900) { e.stopImmediatePropagation(); e.preventDefault(); return; }
  b._tapAt = now;
}, true);
// Mientras se guarda algo, las fichas no se cierran (ni con la X, ni tocando fuera, ni con atrás)
let SAVING = 0;
function sheet(title, body, footer, opts = {}) {
  if (typeof hideTip === "function") hideTip();  // que no se quede encima el globo del dato que se tocó
  const tkey = opts.key || (typeof title === "string" ? title : null);
  if (tkey && LAST_SHEET && LAST_SHEET.key === tkey && LAST_SHEET.ctl.el.isConnected && !LAST_SHEET.ctl.el.parentNode.classList.contains("closing")
      && Date.now() - LAST_SHEET.t < 1200) return LAST_SHEET.ctl;
  // Los modales se apilan: uno nuevo se abre encima. Si se abre uno que ya estaba más abajo (mismo título o misma clave),
  // se vuelve a ese nivel: se cierran los de encima y él mismo, y se abre de nuevo en su sitio (sin escaleras infinitas).
  const skey = opts.key || tkey;
  if (skey) { const i = SHEET_STACK.findIndex((x) => x.key === skey); if (i >= 0) SHEET_STACK.slice(i).reverse().forEach((x) => x.close(true)); }
  S.sheetOpen++;
  document.body.classList.add("modal-open");
  const bd = h("div", { class: "backdrop" + (opts.center ? " center" : "") + (opts.full ? " full" : "") + (opts.cls ? " " + opts.cls : "") });
  const hid = Math.random().toString(36).slice(2);
  histIdle(() => { try { if (!bd.classList.contains("closing")) history.pushState({ sheet: hid }, ""); } catch (e) { /* sin historial */ } });
  let popped = false;
  const close = (instant) => {
    if (!bd.isConnected || bd.classList.contains("closing")) return;
    if (!popped && history.state && history.state.sheet === hid) { POP_SKIP++; history.back(); }
    OPEN_SHEETS.delete(close);
    const si = SHEET_STACK.findIndex((x) => x.close === close); if (si >= 0) SHEET_STACK.splice(si, 1);
    bd.classList.add("closing"); if (instant === true) bd.style.display = "none";
    S.sheetOpen--; document.removeEventListener("keydown", onKey);
    setTimeout(() => bd.remove(), 140);
    if (!S.sheetOpen) document.body.classList.remove("modal-open");
    if (opts.onClose) opts.onClose();
    if (!S.sheetOpen && S.pendingRefresh) { S.pendingRefresh = false; refresh(); }
  };
  // Fichas de crear o editar datos (opts.guard): si has cambiado algo y la cierras sin guardar, pregunta antes de descartar
  let dirty = false;
  const userClose = async () => {
    if (SAVING) return;
    if (opts.guard && dirty && !(await confirmDiscard())) return;
    close();
  };
  const onKey = (e) => { if (e.key === "Escape" && bd === document.querySelector("#sheet-root .backdrop:last-child")) userClose(); };
  document.addEventListener("keydown", onKey);
  OPEN_SHEETS.add(close);
  SHEET_STACK.push({ key: skey, close, pop: async () => {
    if (SAVING) { try { history.pushState({ sheet: hid }, ""); } catch (e) { /* */ } return; }
    if (opts.guard && dirty && !(await confirmDiscard())) { try { history.pushState({ sheet: hid }, ""); } catch (e) { /* */ } return; }
    popped = true; close(); } });
  const titleEl = h("h2", null, title), subEl = h("div", { class: "sheet-sub" }), descEl = h("div", { class: "sheet-desc hidden" }), extraEl = h("div", { class: "title-x" });
  const backEl = h("button", { class: "icon-btn round hidden", "aria-label": "Atrás" }, icon("back"));
  const bodyEl = h("div", { class: "sheet-b" });
  const footEl = h("div", { class: "sheet-f" });
  const sh = h("div", { class: "sheet" + (opts.wide ? " wide" : "") },
    h("div", { class: "grab" }),
    h("div", { class: "sheet-h" }, backEl, h("div", { class: "sheet-t" }, h("div", { class: "title-row" }, titleEl, extraEl), subEl, descEl),
      h("button", { class: "icon-btn round sheet-x", onclick: userClose, "aria-label": "Cerrar" }, icon("x"))),
    bodyEl, footEl);
  bd.append(sh);
  bd.addEventListener("mousedown", (e) => { if (e.target === bd) userClose(); });
  // En el móvil se cierra arrastrando hacia abajo (desde la cabecera, o desde el contenido si está arriba del todo)
  let drag = null;
  sh.addEventListener("touchstart", (e) => {
    if (!matchMedia("(max-width: 640px)").matches || e.touches.length !== 1 || e.target.closest("input, textarea, select, .sst-cal, canvas")) return;
    const inHead = !!e.target.closest(".grab, .sheet-h");
    if (!inHead && bodyEl.scrollTop > 0) return;
    drag = { y: e.touches[0].clientY, x: e.touches[0].clientX, t: Date.now(), dy: 0, on: false, head: inHead };
  }, { passive: true });
  sh.addEventListener("touchmove", (e) => {
    if (!drag) return;
    const dy = e.touches[0].clientY - drag.y, dx = e.touches[0].clientX - drag.x;
    if (!drag.on) {
      if (Math.abs(dy) < 8 && Math.abs(dx) < 8) return;
      if (dy <= 0 || Math.abs(dx) > Math.abs(dy) || (!drag.head && bodyEl.scrollTop > 0)) { drag = null; return; }
      drag.on = true; sh.style.transition = "none";
    }
    drag.dy = Math.max(0, dy); sh.style.transform = `translateY(${drag.dy}px)`; e.preventDefault();
  }, { passive: false });
  const endDrag = async () => {
    if (!drag) return;
    const d = drag; drag = null; if (!d.on) return;
    const fast = d.dy / Math.max(1, Date.now() - d.t) > 0.6;
    sh.style.transition = "transform .18s ease";
    if (d.dy > 110 || (fast && d.dy > 40)) {
      sh.style.transform = "translateY(100%)";
      const before = bd.isConnected; await userClose();
      if (before && bd.isConnected && !bd.classList.contains("closing")) sh.style.transform = "";  // no se cerró (cambios sin guardar)
    } else sh.style.transform = "";
  };
  sh.addEventListener("touchend", endDrag); sh.addEventListener("touchcancel", endDrag);
  const dirtyCbs = [];
  const setDirty = () => { if (dirty) return; dirty = true; dirtyCbs.forEach((f) => f()); };
  if (opts.guard) { const mark = (e) => { if (e.isTrusted) setDirty(); }; bodyEl.addEventListener("input", mark); bodyEl.addEventListener("change", mark); }
  $("#sheet-root").append(bd);
  const ctl = {
    close, el: sh, markDirty: () => setDirty(), isDirty: () => dirty, onDirty: (f) => dirtyCbs.push(f),
    set(t, b, f, o = {}) {
      const clean = (x) => [].concat(x || []).flat(Infinity).filter((k) => k != null && k !== false);
      titleEl.textContent = t; subEl.textContent = o.sub || ""; subEl.classList.toggle("hidden", !o.sub);
      descEl.textContent = o.desc || ""; descEl.classList.toggle("hidden", !o.desc); sh.classList.toggle("big-title", !!o.big);
      extraEl.replaceChildren(...clean(o.titleExtra)); extraEl.classList.toggle("hidden", !clean(o.titleExtra).length);
      backEl.classList.toggle("hidden", !o.back); backEl.onclick = o.back || null;
      bodyEl.replaceChildren(...clean(b)); bodyEl.scrollTop = 0;
      const fc = clean(f); footEl.replaceChildren(...fc); footEl.classList.toggle("hidden", !fc.length);
    },
  };
  ctl.set(title, body, footer, opts);
  LAST_SHEET = { key: tkey, ctl, t: Date.now() };
  return ctl;
}

// Confirmación al salir con cambios sin guardar
function confirmDiscard() {
  return new Promise((res) => {
    const done = (v) => { bd.classList.add("closing"); setTimeout(() => bd.remove(), 140); document.removeEventListener("keydown", key, true); res(v); };
    const key = (e) => { if (e.key === "Escape") { e.stopPropagation(); done(false); } };
    const bd = h("div", { class: "backdrop dlg-bd", onmousedown: (e) => { if (e.target === bd) done(false); } },
      h("div", { class: "dlg", role: "alertdialog" }, h("b", null, "¿Descartar los cambios?"), h("p", null, "Lo que has cambiado no se guardará."),
        h("div", { class: "dlg-b" }, h("button", { class: "btn", onclick: () => done(false) }, "Seguir editando"), h("button", { class: "btn danger-solid", onclick: () => done(true) }, "Descartar"))));
    document.addEventListener("keydown", key, true);
    $("#sheet-root").append(bd);
  });
}
// Texto de una etiqueta con icono: recortado a la altura de las mayúsculas para que quede centrado con el icono en cualquier fuente
const tx = (s) => h("span", { class: "tx" }, s);
function icon(name) {
  const P = {
    x: "M6 6l12 12M18 6L6 18", back: "M15 18l-6-6 6-6", left: "M15 18l-6-6 6-6", right: "M9 18l6-6-6-6",
    plus: "M12 5v14M5 12h14", clock: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 7v5l3 2", ok: "M5.5 12.5l4 4L18.5 7.5", key: "M7.5 15a3.5 3.5 0 1 1 0-7 3.5 3.5 0 0 1 0 7zM11 11.5h10M18 11.5v3M15 11.5v2", edit: "M4 20h4L19 9l-4-4L4 16zM14 6l4 4", search: "M11 19a8 8 0 1 0 0-16 8 8 0 0 0 0 16zM21 21l-4.3-4.3", lock: "M7 11V8a5 5 0 0 1 10 0v3M5 11h14v10H5z",
    star: "M12 3l2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1L3.2 9.5l6.1-.9z", chev: "M6 9l6 6 6-6",
    minus: "M5 12h14", image: "M4 5h16v14H4zM8.5 10.5a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3zM20 15l-5-5-9 9", bars: "M5 20v-7M12 20V5M19 20v-11", barcode: "M4 5v14M7 5v14M10 5v14M14 5v14M16 5v14M20 5v14", camera: "M4 8h3l2-3h6l2 3h3v11H4zM12 17a4 4 0 1 0 0-8 4 4 0 0 0 0 8z", out: "M14 4h6v6M20 4l-9 9M18 14v6H4V6h6",
    phone: "M8 2.5h8a1.5 1.5 0 0 1 1.5 1.5v16a1.5 1.5 0 0 1-1.5 1.5H8A1.5 1.5 0 0 1 6.5 20V4A1.5 1.5 0 0 1 8 2.5zM11 18.5h2",
    activity: "M4 6h3M4 12h3M4 18h3M10 6h10M10 12h10M10 18h10", list: "M9 6h11M9 12h11M9 18h11M4.5 6h.01M4.5 12h.01M4.5 18h.01",
    gear: "M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z",
    swap: "M7 7h13l-3-3M17 17H4l3 3", up: "M12 19V5M6 11l6-6 6 6", pill: "M10.5 20.5l10-10a4.95 4.95 0 0 0-7-7l-10 10a4.95 4.95 0 0 0 7 7zM8.5 8.5l7 7", plug: "M9 2v5M15 2v5M6 7h12v4a6 6 0 0 1-12 0zM12 17v5", flag: "M5 21V4M5 4h12l-2.5 4L17 12H5", flame: "M12 3c1 3 4 5 4 9a4 4 0 0 1-8 0c0-2 1-3 2-4 0 2 1 3 2 3 0-3-1-5 0-8z", bolt: "M13 2L4 14h7l-1 8 9-12h-7z", cal: "M4 6h16v14H4zM4 10h16M8 3v4M16 3v4",
    target: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 16a4 4 0 1 0 0-8 4 4 0 0 0 0 8z", shield: "M12 3l7 3v5c0 5-3 8.5-7 10-4-1.5-7-5-7-10V6z", bell: "M6 16V11a6 6 0 0 1 12 0v5l1.5 2h-15zM10 20a2 2 0 0 0 4 0", medal: "M12 21a6 6 0 1 0 0-12 6 6 0 0 0 0 12zM8.5 9.5L6 3h4l2 5M15.5 9.5L18 3h-4l-2 5", check: "M5 12l5 5 9-10", route: "M6 19a2 2 0 1 0 0-4 2 2 0 0 0 0 4zM18 9a2 2 0 1 0 0-4 2 2 0 0 0 0 4zM6 15V9a4 4 0 0 1 4-4h6M18 9v6a4 4 0 0 1-4 4H8", dumbbell: "M6 7v10M3 9v6M18 7v10M21 9v6M6 12h12", trophy: "M8 4h8v5a4 4 0 0 1-8 0zM8 6H5a3 3 0 0 0 3 4M16 6h3a3 3 0 0 1-3 4M12 13v4M8 20h8M10 17h4v3h-4z", scale: "M5 4h14v16H5zM9 9a3 3 0 0 1 6 0M12 9l1-2",
  };
  const s = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  s.setAttribute("viewBox", "0 0 24 24"); s.setAttribute("width", "18"); s.setAttribute("height", "18");
  s.setAttribute("fill", "none"); s.setAttribute("stroke", "currentColor"); s.setAttribute("stroke-width", "2");
  s.setAttribute("stroke-linecap", "round"); s.setAttribute("stroke-linejoin", "round");
  const p = document.createElementNS("http://www.w3.org/2000/svg", "path"); p.setAttribute("d", P[name]); s.append(p);
  return s;
}
function mono(name, cat, img, lg) {
  if (img === PH_LOADING) return h("div", { class: "mono" + (lg ? " lg" : "") }, phLoading(lg));
  const words = (name || "?").replace(/[()/—-]/g, " ").split(/\s+/).filter((w) => w.length > 1 || /\d/.test(w));
  const ini = ((words[0] || "?")[0] + ((words[1] || "")[0] || "")).toUpperCase();
  const hue = CAT_HUE[cat] ?? (([...(cat || name)].reduce((a, c) => a + c.charCodeAt(0), 0) * 37) % 360);
  const src = img ? (/^(\/|data:|https?:)/.test(img) ? img : "/" + img) : null;
  return h("div", { class: "mono" + (lg ? " lg" : "") + (src ? " has-img" : ""), style: { "--h": hue } }, src ? h("img", { src, alt: "", loading: "lazy", onerror: (e) => { const m = e.target.parentNode; if (m) { m.classList.remove("has-img"); m.textContent = ini; } } }) : ini);
}
// Solo se marca lo que es menos fiable que la etiqueta (estimación, provisional, pendiente): lo bueno no necesita etiqueta.
// Qué es aproximado en una entrada: un badge por cada cosa. «Cantidad a ojo» (no pesada) y «Valores a ojo» (no son de la
// etiqueta ni de tu histórico: estimados o sin confirmar). Una comida estimada entera lleva los dos.
// Valores de la etiqueta (a mano o de Open Food Facts): una marca discreta junto al nombre
// Valores de la etiqueta (a mano o de Open Food Facts): un sello en la esquina de la foto (en las tarjetas y en las listas)
const isLbl = (f) => !!(f && f.status === "etiqueta" && f.kind !== "receta" && !isSupp(f));
const SEAL_SVG = '<svg viewBox="0 0 24 24"><path class="s1" d="M12 2.5l2.3 1.7 2.9-.3 1.1 2.7 2.6 1.4-.6 2.8 1.2 2.6-2.2 1.9-.3 2.9-2.8.6L14.5 21 12 19.6 9.5 21l-1.7-2.3-2.8-.6-.3-2.9-2.2-1.9 1.2-2.6-.6-2.8 2.6-1.4 1.1-2.7 2.9.3z"/><path class="s2" d="M8.4 12.1l2.4 2.4 4.8-5"/></svg>';
const SEAL_TIP = "Valores de la etiqueta\nVerificados: copiados de la etiqueta o de Open Food Facts";
// En las tarjetas: el sello con «Etiqueta» (se entiende sin más); en las listas, solo el sello. Mantener pulsado o pasar el ratón: qué significa
const lblSeal = (big) => h("span", { class: "lbls" + (big ? " big" : ""), "data-tip": SEAL_TIP, html: SEAL_SVG + (big ? "<b>Etiqueta</b>" : "") });
// Ya no va sello en la foto (se confundía con «seleccionado»): en las listas, lo bueno no se marca; en las fichas, una pastilla con el origen
// Open Food Facts: un código de barras verde en la esquina de abajo a la derecha de la foto (en listas y tarjetas)
const offBadge = () => h("span", { class: "n-b off on-ph", "data-tip": "Valores de Open Food Facts\nCopiados de la etiqueta por su código de barras", html: BAR_SVG });
const withSeal = (el, f) => (isLbl(f) && isOffF(f) ? h("span", { class: "phw" }, el, offBadge()) : el);
const isOffF = (f) => /^open food facts/i.test((f && f.source) || "");
// En las listas: «OFF» pequeño en verde para lo que viene de Open Food Facts (como el ≈ ámbar para lo estimado)
// Distintivos junto al nombre (todos iguales de forma, cada uno su color): ≈ ámbar valores estimados · ojo gris cantidad a ojo ·
// código de barras verde valores de Open Food Facts. Mantener pulsado o pasar el ratón: qué significa.
const BAR_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M4 6v12M7.5 6v12M11 6v12M14 6v12M16.5 6v12M20 6v12"/></svg>';
const offMini = () => null;  // ya no va junto al nombre: va sobre la foto (withSeal)
const eyeB = () => h("span", { class: "n-b eye", "data-tip": EYE_TIP, html: EYE_SVG });
const srcPill = (f) => h("span", { class: "n-b lbl big", "data-tip": isOffF(f) ? "Valores de la etiqueta\nDe Open Food Facts, por su código de barras" : "Valores de la etiqueta\nCopiados del envase" },
  h("b", null, isOffF(f) ? "Open Food Facts" : "Etiqueta"));
// ---------------------------------------------------- piezas comunes de las fichas de comida
// Distintivos: ≈ ámbar = valores estimados; ojo = cantidad a ojo; sello verde en la foto = valores de la etiqueta
const APPROX_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M5 9.5c2-2 4-2 7 0s5 2 7 0M5 15.5c2-2 4-2 7 0s5 2 7 0"/></svg>';
const EYE_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12zM12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z"/></svg>';
const FORK_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M7 3v8a2 2 0 0 0 2 2v8M5 3v5a2 2 0 0 0 4 0V3M17 21V3c-2 1-3 4-3 7h3"/></svg>';
const EST_TIP = "Valores estimados\nNo vienen de una etiqueta: comida fuera o producto sin etiqueta";
const EYE_TIP = "Cantidad a ojo\nSin pesar ni contar";
const bEst = (big) => h("span", { class: "n-b est" + (big ? " big" : ""), "data-tip": EST_TIP, html: APPROX_SVG + (big ? "<b>Estimado</b>" : "") });
const eyeMark = () => h("span", { class: "n-eye", "data-tip": EYE_TIP, html: EYE_SVG });
const isEstQ = (q) => ["estimacion", "provisional", "pendiente"].includes(q);
const estOf = (es) => [].concat(es).some((e) => isEstQ(e.quality));  // algo apuntado a mano con valores exactos no es estimado
// Compatibilidad: donde antes iban las pastillas «Cantidad a ojo» / «Valores a ojo», ahora el ≈ (si los valores son estimados)
const estTag = (es) => (estOf(es) ? bEst() : null);
const forkMono = (big) => h("span", { class: "mono est-m" + (big ? " lg" : ""), html: FORK_SVG });
// Foto del producto con el sello de la etiqueta (o los cubiertos si es una comida fuera)
const entryPhoto = (e, fo, big) => (e.kind === "estimacion" ? (e.image ? mono(e.name, null, e.image, big) : forkMono(big)) : withSeal(mono(e.name, fo.category, fo.image, big), fo));
// Comida y hora como pastillas (la comida es un desplegable; la hora, el selector del sistema)
function mealPill(val) {
  const sel = h("select", { "aria-label": "Comida" }, MEALS.map(([k, l]) => h("option", { value: k, selected: k === (val || defaultMeal()) }, l)));
  return { el: h("label", { class: "n-pill sel" }, sel, icon("chev")), get value() { return sel.value; } };
}
function timePill(val, nowBtn = true) {
  // Sin hora: «Sin hora» en vez de «--:--»; al tocar, el selector del sistema. Con nowBtn, al lado «Ahora» pone la hora actual.
  const inp = h("input", { type: "time", value: val || "", "aria-label": "Hora" });
  const empty = h("span", { class: "n-pill-e" }, "Sin hora");
  const lab = h("label", { class: "n-pill time" + (val ? "" : " empty") }, icon("clock"), empty, inp);
  const now = nowBtn ? h("button", { type: "button", class: "n-pill now", onclick: () => { inp.value = nowHM(); sync(); inp.dispatchEvent(new Event("change")); } }, "Ahora") : null;
  const clr = nowBtn ? h("button", { type: "button", class: "n-pill-x", "aria-label": "Quitar la hora", onclick: (e) => { e.preventDefault(); inp.value = ""; sync(); inp.dispatchEvent(new Event("change")); } }, "×") : null;
  if (clr) lab.append(clr);
  const el = nowBtn ? h("span", { class: "n-tp" }, lab, now) : lab;
  const sync = () => { lab.classList.toggle("empty", !inp.value); if (now) now.classList.toggle("hidden", !!inp.value); };
  sync();
  inp.addEventListener("change", sync); inp.addEventListener("input", sync); inp.addEventListener("blur", sync);
  lab.addEventListener("click", () => { if (!lab.classList.contains("empty")) return; lab.classList.remove("empty"); try { inp.showPicker(); } catch (e) { inp.focus(); } });
  return { el, get value() { return inp.value || null; }, input: inp };
}
const whenPills = (meal, time, right) => h("div", { class: "n-when" }, meal.el, time.el, right || null);
// kcal grandes y las tres casillas de macros (las mismas en todas las fichas)
// kcal grandes con las etiquetas P/C/G al lado (las mismas que en las comidas de Hoy)
function kcalBig(n, extra) {
  n = n || {};
  const g = (f) => v(n, f, n[f] != null && n[f] < 10 && n[f] % 1 ? 1 : 0);
  return h("div", { class: "n-sum" }, h("div", { class: "n-sum-l" }, h("b", { class: "num" }, v(n, "kcal"), h("small", null, "kcal")),
    h("div", { class: "mchips num" }, h("i", { class: "p" }, g("protein_g")), h("i", { class: "c" }, g("carbs_g")), h("i", { class: "g" }, g("fat_g")))), extra || null);
}
function macroTiles(n) {  // ya van junto a las kcal (kcalBig): no se repiten
  return document.createTextNode("");
}
function macroTilesOld(n) {
  return h("div", { class: "n-mac" }, [["p", "Proteína", "protein_g"], ["c", "Carbos", "carbs_g"], ["g", "Grasas", "fat_g"]].map(([k, l, f]) =>
    h("div", null, h("span", null, h("i", { class: "d-" + k }), l), h("b", { class: "num" }, v(n, f, n && n[f] != null && n[f] < 10 ? 1 : 0), " g"))));
}
// Cabecera de ficha: foto, nombre, línea gris y (opcional) distintivo
const nHead = (ph, name, sub, badge) => h("div", { class: "n-hd" }, ph, h("div", { class: "n-hd-t" }, h("b", null, name), sub ? h("span", null, sub) : null, badge || null));
// Contador con − y + (cantidad o raciones)
function stepperEl(input, onStep) {
  return h("div", { class: "n-step" }, h("button", { type: "button", onclick: () => onStep(-1), "aria-label": "Menos" }, icon("minus")), input,
    h("button", { type: "button", onclick: () => onStep(1), "aria-label": "Más" }, icon("plus")));
}
const primaryBtn = (txt, onclick) => h("button", { class: "btn primary lg n-btn", onclick }, txt);
const lblMark = () => null;
function qBadge(q) { return q && q !== "etiqueta" ? h("span", { class: "q " + q, title: QUAL[q] }, QUAL[q]) : null; }
function macroTxt(n, cls = "mc") {
  return h("span", { class: cls }, h("span", { class: "p" }, "P ", v(n, "protein_g")), " · ", h("span", { class: "c" }, "C ", v(n, "carbs_g")), " · ", h("span", { class: "g" }, "G ", v(n, "fat_g")));
}

// ---------------------------------------------------------------- vista Hoy
function viewHoy() {
  const st = S.day; if (!st) return h("div");
  const closed = st.status === "cerrado";
  const isToday = st.date === st.today;
  const head = h("div", { class: "dayhead" },
    h("button", { class: "icon-btn", onclick: () => goDay(addDays(S.date, -1)), title: "Día anterior" }, icon("left")),
    (() => { const dp = h("input", { type: "date", class: "dh-pick", max: st.today, value: st.date, "aria-label": "Ir a un día", onchange: (e) => { const v = e.target.value; if (!v || v > st.today) { e.target.value = st.date; return; } goDay(v); } });
      return h("button", { class: "dh-cal icon-btn", title: "Ir a un día", onclick: () => { try { dp.showPicker(); } catch (_) { dp.focus(); dp.click(); } } }, icon("cal"), dp); })(),
    h("div", { class: "dh-t" }, h("h1", null, isToday ? "Hoy" : [h("span", { class: "dl-l" }, dateLabel(st.date)), h("span", { class: "dl-s" }, dateLabel(st.date, { weekday: "short", day: "numeric", month: "short" }))]),
      isToday ? h("span", { class: "muted", style: { fontSize: "14px" } }, dateLabel(st.date, { weekday: "short", day: "numeric", month: "short" })) : null),
    h("button", { class: "icon-btn", onclick: () => goDay(addDays(S.date, 1)), title: "Día siguiente", disabled: S.date >= st.today }, icon("right")),
    h("span", { class: "spacer" }),
    !isToday ? h("button", { class: "btn ghost sm", onclick: () => goDay(st.today) }, "Ir a hoy") : null,
    partyBtn(st),
    closed ? h("span", { class: "pill locked", title: "Día cerrado" }, icon("lock"), h("span", { class: "pl-t" }, "Cerrado")) : h("span", { class: "pill open" }, "Abierto"));
  // Días anteriores sin cerrar: aviso en el propio día (no al añadir, que suele hacerlo el agente)
  const prev = (st.open_days || []).filter((d) => d < st.date);
  const warn = prev.length ? h("div", { class: "openwarn" }, icon("lock"),
    h("span", null, prev.length === 1 ? "Sin cerrar:" : `${prev.length} días sin cerrar:`),
    prev.map((d) => h("button", { class: "ow-d", onclick: () => goDay(d) }, tx(dateLabel(d, { weekday: "short", day: "numeric", month: "short" }))))) : null;
  const wrap = h("div", { class: closed ? "locked" : "" }, head, suppReminders(st), warn, summaryCard(st), bodyStrip(st));
  for (const [m] of MEALS) { const mb = mealBlock(st, m, closed); if (mb) wrap.append(mb); }
  const al = alcoholLine(st); if (al) wrap.append(al);
  const cb = cycleBlock(st, closed); if (cb) wrap.append(cb);
  const sb = suppBlock(st, closed); if (sb) wrap.append(sb);
  wrap.append(h("div", { class: "closebar" }, closed
    ? h("button", { class: "btn ghost", onclick: () => reopenSheet(st.date) }, "Reabrir día")  // el resumen del cierre está en «Desglose»
    : h("button", { class: "btn primary", onclick: () => closeSheet(st.date) }, "Cerrar día")));
  return wrap;
}

// Resumen del día (prototipo B): anillo de kcal + anillos de macros; al tocarlo, el desglose completo.
const NS_SVG = "http://www.w3.org/2000/svg";
const svgE = (t, a) => { const e = document.createElementNS(NS_SVG, t); for (const k in a) e.setAttribute(k, a[k]); return e; };
function ringSvg(size, r, w, p, cls, center, laps) {
  const C = 2 * Math.PI * r, svg = svgE("svg", { width: size, height: size, viewBox: `${-size / 2} ${-size / 2} ${size} ${size}`, class: "ring " + cls });
  svg.append(svgE("circle", { r, fill: "none", "stroke-width": w, class: "rg-bg" }));
  if (p > 0) svg.append(svgE("circle", { r, fill: "none", "stroke-width": w, class: "rg-fg", "stroke-linecap": "round", "stroke-dasharray": `${C * Math.min(1, p)} ${C}`, transform: "rotate(-90)" }));
  if (laps && p > 1) {
    // Lo que te pasas: otra vuelta encima con su color más oscuro (y otra aún más oscura si pasas del doble), con sombrita donde empieza
    const id = Math.random().toString(36).slice(2, 7), defs = svgE("defs", {});
    const f = svgE("filter", { id: "rsh" + id, x: "-30%", y: "-30%", width: "160%", height: "160%" });
    f.append(svgE("feDropShadow", { dx: 0, dy: 0, stdDeviation: 2, "flood-opacity": 0.4 })); defs.append(f); svg.prepend(defs);
    // cada vuelta de más, su color un poco más oscuro (hasta 5 vueltas)
    const lapC = [78, 58, 42, 30].map((x) => `color-mix(in srgb, var(--lap-base) ${x}%, #000)`);
    for (let k = 1; k < 5 && p > k; k++) {
      const ex = Math.min(1, p - k);
      svg.append(svgE("circle", { r, fill: "none", "stroke-width": w, style: `stroke:${lapC[k - 1]}`, "stroke-linecap": "round", "stroke-dasharray": `${C * ex} ${C}`, transform: "rotate(-90)", filter: `url(#rsh${id})` }));
    }
  }
  for (const [y, txt, c] of center) { const t = svgE("text", { y, "text-anchor": "middle", class: c }); t.textContent = txt; svg.append(t); }
  return svg;
}
// Objetivo de hoy: cómo sale y con qué cuenta (lo que aún no se sabe se supone)
function goalSheet(st) {
  const tg = st.target || {}, closed = st.status === "cerrado", isToday = st.date === st.today;
  const TT = isToday ? "Objetivo de hoy" : "Objetivo del día", EAT = isToday ? " kcal para comer hoy" : " kcal para comer";
  const change = async () => { sh.close(); const d = await api("GET", "/api/settings"); targetSheet(d.current_target, null); };
  const sub = dateLabel(st.date, { weekday: "long", day: "numeric", month: "long" });
  if (!tg.dynamic) {
    const sh = sheet(TT, [h("div", { class: "goal-hero" }, h("b", { class: "num" }, tg.kcal ? fmt(tg.kcal) : "—"), h("span", null, EAT)),
      h("div", { class: "note" }, tg.mode ? `Objetivo fijo: ${fmt(tg.kcal)} kcal todos los días, te muevas lo que te muevas.` : "Aún no tienes objetivo.")],
      [h("span", { class: "grow" }), h("button", { class: "btn", onclick: change }, "Cambiar objetivo")], { sub });
    return;
  }
  // Dos pasos: lo que gastarás hoy (con la digestión de lo que vas a comer) y le quitas el déficit. Así «lo que gastarás»
  // es el mismo gasto que el de Hoy y el desglose cuando comas lo que te queda (spend = comer − déficit).
  const P = tg.base_parts || {}, off = tg.kcal_offset || 0, tef = tg.tef_pct || 0.1;
  const base = tg.base_kcal || 0, eat = tg.kcal, spend = eat - off, dig = spend - base, en = st.energy;
  const step = (n, title, op, val, desc, extra, last) => h("div", { class: "gp-step" + (last ? " last" : "") },
    h("span", { class: "gp-n" }, String(n)),
    h("div", { class: "gp-c" },
      h("div", { class: "gp-h" }, h("span", { class: "gp-t" }, title, op ? h("span", { class: "gp-op num" }, op) : null), h("b", { class: "num" }, fmt(val))),
      desc ? h("div", { class: "gp-s" }, desc) : null, extra || null));
  const sh = sheet(TT, [
    h("div", { class: "goal-hero" }, h("b", { class: "num" }, fmt(eat)), h("span", null, EAT)),
    h("div", { class: "gp" },
      step(1, isToday ? "Lo que gastarás hoy" : "Gasto previsto", null, spend, null, h("div", { class: "gp-parts" }, ...partsBlock([
        ["bmr", "Metabolismo basal", P.bmr || 0, tg.weight_kg ? `en reposo · ${kgf(tg.weight_kg)} kg` : "en reposo"],
        ["neat", "Día a día", P.neat || 0, st.day.neat_kcal == null ? "uno normal hasta que elijas al cerrar" : (st.energy && st.energy.neat_source) || "el que elegiste"],
        ["steps", "Pasos", P.steps || 0, stepsPlanTxt(st)],
        ...((P.exercise_list || []).length ? P.exercise_list.map(exPart) : [["ex", "Entrenos", 0, "ninguno apuntado (no se prevén)"]]),
        ...(P.ajuste ? [["cal", "Ajuste de calibración", P.ajuste, "según cómo cambia tu peso"]] : []),
        ["tef", "Digestión", dig, `${fmt(tef * 100)} % de lo que vas a comer (${fmt(eat)})`]]),
        en && en.total != null && !closed && isToday && (st.totals.kcal || 0) < eat ? h("div", { class: "gp-s gp-tef" },
          `El gasto de Hoy (${fmt(en.total)}) es lo que llevas: llegará a ${fmt(spend)} cuando comas lo que te queda.`)
        // Día cerrado: el previsto cuenta la digestión de lo que tocaba comer; el real, la de lo comido
        : en && en.total != null && closed && Math.round(en.total) !== Math.round(spend) ? h("div", { class: "gp-s gp-tef" },
          `Gasto real: ${fmt(en.total)} kcal, con la digestión de lo comido (${fmt(st.totals.kcal || 0)} kcal).`) : null)),
      step(2, off < 0 ? "Quitas tu déficit" : off > 0 ? "Sumas tu superávit" : "Comes lo mismo que gastas", off ? signed(off, 0) : null, eat,
        off < 0 ? "Comiendo esto, el día acaba en tu déficit." : off > 0 ? "Comiendo esto, el día acaba en tu superávit." : "Comiendo esto, el día acaba en equilibrio.", null, true)),
    !closed ? h("div", { class: "note" }, (tg.steps_pending ? "Los pasos se prevén y el día a día es uno normal" : "El día a día es uno normal")
      + " hasta que cierres el día (por eso el gasto de Hoy lleva *). Al cerrar se ajusta con lo real. Los entrenos cuentan cuando los apuntas.") : null],
    [h("span", { class: "grow" }), h("button", { class: "btn", onclick: change }, "Cambiar objetivo")], { sub });
}
// Con qué pasos cuenta el objetivo y por qué (ver step_projection en el servidor)
function stepsPlanTxt(st) {
  const tg = st.target || {}, sp = tg.steps_plan, P = tg.base_parts || {};
  if (!sp) return tg.steps_pending ? `${fmt(tg.projected_steps || 0)} previstos` : `${fmt(P.steps_n || 0)} reales`;
  const n = fmt(sp.steps || 0), isToday = st.date === st.today;
  if (sp.mode === "manual") return `${n} apuntados a mano`;
  if (sp.mode === "ritmo") {
    const src = sp.rest_label === "un día normal" ? "en un día normal (aún no hay tu historial por horas)" : sp.rest_label === "tus últimos días" ? "según tus últimos días" : sp.rest_label;
    return `${n} previstos: llevas ${fmt(sp.now)} + ~${fmt(sp.rest)} que sueles andar desde las ${sp.from} ${src}`;
  }
  if (sp.mode === "media") return `${n} previstos: ${sp.mean_label || "tu media"}` + (sp.now == null ? (isToday ? " (aún sin pasos de hoy)" : " (sin pasos apuntados)") : ` (llevas ${fmt(sp.now)}: vas por debajo de tu ritmo)`);
  // Los pasos que cuentan para el gasto: el total menos los del entreno (como en el desglose del día)
  return `${fmt(Math.max(0, (sp.steps || 0) - (P.steps_in_acts || 0)))} pasos` + (P.steps_in_acts ? ` (sin los ${fmt(P.steps_in_acts)} del entreno)` : "");
}
// Gasto y balance que se enseñan: hoy, lo gastado HASTA AHORA (metabolismo y día a día por la parte del día que ha pasado);
// otro día, el del día entero
const gTot = (st) => st.energy.now ? st.energy.now.total : st.energy.total;
const gBal = (st) => st.energy.now ? Math.round((st.totals.kcal || 0) - st.energy.now.total) : st.balance;
// Qué cuenta el gasto de hoy y con qué cuenta el objetivo
function gastoTip(st) {
  const en = st.energy, tg = st.target || {};
  const lines = en.now ? ["Gasto por ahora", "Metabolismo y día a día de lo que va de día + pasos + entrenos + digestión de lo comido."]
    : ["Gasto del día", "Metabolismo + día a día + pasos + entrenos + digestión de lo comido."];
  lines.push("## Día a día", `Lo que te mueves sin contar pasos ni entrenos (de pie, tareas de casa…). Al cerrar eliges cómo fue; «normal» ≈ ${fmt(Math.round(150 * (en.neat_factor || 1)))} kcal para tu peso (150 para 75 kg, proporcional al peso).`);
  if (tg.dynamic) lines.push("## Cómo sale tu objetivo de comida", "(metabolismo + día a día + pasos + entrenos " + (tg.kcal_offset < 0 ? "− " : "+ ") + fmt(Math.abs(tg.kcal_offset || 0)) + ") ÷ 0,9", "El ÷ 0,9 es la digestión: comer gasta un 10 % de lo que comes.");
  if (tg.dynamic) lines.push("## Ya cuenta con", "pasos: " + stepsPlanTxt(st), "un día a día normal", "los entrenos que ya estén apuntados");
  return lines.join("\n");
}
// El anillo compara lo comido con lo que «toca» comer; el balance, lo comido con lo gastado.
// No coinciden al pasarte: comer más también gasta algo más en digestión (10 %).
function ringTip(st) {
  const t = st.totals, tg = st.target || {}, kc = t.kcal || 0;
  if (!tg.kcal) return null;
  const d = kc - tg.kcal;
  return [d > 0 ? `${fmt(d)} kcal por encima de lo que tocaba comer` : `Te quedan ${fmt(-d)} kcal para el objetivo`,
    `Comido | ${fmt(kc)} kcal`, `Objetivo de comida | ${fmt(tg.kcal)} kcal`,
    tg.dynamic ? "Es lo que toca comer para que, con lo que gastas, el día acabe en tu objetivo." : null].filter(Boolean).join("\n");
}
function balTip(st) {
  const tg = st.target || {}, en = st.energy, b = gBal(st);
  const goal = tg.dynamic ? (tg.kcal_offset || 0) : tg.kcal && en.total != null ? Math.round(tg.kcal - en.total) : null;
  return ["Balance = comido − gastado", `${en.now ? "Por ahora" : "Día"} | ${b == null ? "?" : signed(b)} kcal`,
    goal != null ? `Objetivo al acabar el día | ${signed(goal)} kcal` : null].filter(Boolean).join("\n");
}
function summaryCard(st) {
  const t = st.totals, tg = st.target || {}, en = st.energy;
  const kcalT = tg.kcal || 0, rest = kcalT && t.kcal != null ? kcalT - t.kcal : null, over = rest != null && rest < 0;
  const open = () => energySheet(st);
  const big = ringSvg(232, 98, 16, kcalT ? (t.kcal || 0) / kcalT : 0, "big" + (over ? " over" : ""), over ? [
    [-34, "Consumido", "rg-l"], [14, v(t, "kcal"), "rg-v"], [40, "/ " + fmt(kcalT) + " kcal", "rg-o"], [64, "+" + fmt(-rest) + " de más", "rg-x" + (-rest / kcalT > 1 ? " hi" : "")]] : [
    ...(rest != null ? [[-34, "Consumido", "rg-l"], [14, v(t, "kcal"), "rg-v"], [40, "/ " + fmt(kcalT) + " kcal", "rg-o"], [64, "quedan " + fmt(rest), "rg-r"]]
      : [[-26, "Consumido", "rg-l"], [22, v(t, "kcal"), "rg-v"], [50, kcalT ? "/ " + fmt(kcalT) + " kcal" : "kcal · sin objetivo", "rg-o"]])], true);
  const macro = (cls, label, f, target, unitT) => {
    return h("div", { class: "mring " + cls }, ringSvg(96, 38, 9, target ? (t[f] || 0) / target : 0, cls, [[3, v(t, f), "rg-mv"], [20, "/ " + unitT + " g", "rg-mo"]], true),
      h("div", { class: "mr-l" }, label));
  };
  const goalTxt = !tg.mode ? "Sin objetivo" : tg.dynamic ? (tg.kcal_offset ? `Objetivo: ${tg.kcal_offset < 0 ? "déficit" : "superávit"} de ${fmt(Math.abs(tg.kcal_offset))} kcal` : "Objetivo: comer lo que gastas") : "Objetivo fijo";
  return h("div", { class: "card summary b" },
    h("button", { class: "sum-goal", title: "Cómo sale tu objetivo de hoy", onclick: () => goalSheet(st) }, goalTxt, tg.dynamic ? h("span", { class: "sg-i" }, "?") : null),
    h("button", { class: "sum-des", onclick: open }, "Desglose ›"),
    tip(h("button", { class: "ring-btn", onclick: open, "aria-label": "Ver desglose" }, big), ringTip(st)),
    h("div", { class: "mrings" },
      macro("p", "Proteína", "protein_g", tg.protein_g, fmt(tg.protein_g)),
      macro("c", "Carbohidratos", "carbs_g", tg.carbs_g, fmt(tg.carbs_g)),
      macro("g", "Grasas", "fat_g", tg.fat_mid_g, fmt(tg.fat_mid_g))),
    h("div", { class: "sum-chips" },
      h("button", { class: "schip", title: "De dónde sale el gasto", onclick: () => energySheet(st, "gasto") }, "Gasto ", h("b", { class: "num" }, fmt(gTot(st)))),
      tip(h("button", { class: "schip", onclick: open }, ...((b) => [b == null ? "Balance " : b < 0 ? "Déficit " : b > 0 ? "Superávit " : "Equilibrio ", b ? h("b", { class: "num" }, fmt(Math.abs(b))) : b == null ? h("b", null, "?") : null])(gBal(st))),
        balTip(st))));
}
// Desglose del día (diseño B): balance arriba, lo comido (macros y comidas) y lo gastado (cada parte con su barra).
// Un entreno o actividad en el gasto: su título (o el tipo si es una actividad suelta), minutos y de dónde salen las kcal
function exPart(x) {
  const tl = (ACT_TYPES.find((a) => a[0] === x.type) || [0, x.type])[1];
  const src = x.source === "agente" ? "estimado por tu agente" : x.source.startsWith("estimado") ? "estimado" : x.source === "manual" ? "lo que apuntaste" : x.source;
  return ["ex", x.description || tl, x.kcal, [x.minutes ? fmt(x.minutes) + " min" : null, src].filter(Boolean).join(" · ")];
}
const stepsSub = (n, inActs) => n == null ? "sin apuntar" : `${fmt(n)} pasos` + (inActs ? ` (sin los ${fmt(inActs)} del entreno)` : "");
// Gasto por partes (barra + filas con su punto de color): el mismo en el desglose y en el objetivo
function partsBlock(parts, empty) {
  return [h("div", { class: "bd-stack big" }, parts.filter((p) => p[2]).map((p) => h("i", { class: "e-" + p[0], style: { flex: p[2] }, "data-tip": `${p[1]}\n${fmt(p[2])} kcal` }))),
    h("div", { class: "bd-parts" }, parts.map(([k, l, val, sub]) => h("div", { class: "bd-p" }, h("i", { class: "dot e-" + k }),
      h("div", { class: "bd-pl" }, h("span", null, l), h("small", null, sub)),
      val == null ? (empty ? empty(k) : h("span", { class: "miss" }, "falta")) : h("div", { class: "bd-pv num" }, h("b", null, fmt(val))))))];
}
function energySheet(st, focus, sh0) {
  const t = st.totals, tg = st.target || {}, c = st.closure, en = st.energy, closed = st.status === "cerrado";
  const bal = gBal(st), kc = t.kcal || 0, nw = en.now;
  // balance que marcaba el objetivo: según gasto, la diferencia elegida; fijo, objetivo − gasto
  const balGoal = tg.dynamic ? (tg.kcal_offset || 0) : tg.kcal && en.total != null ? Math.round(tg.kcal - en.total) : null;
  const pct = (x, of) => (of ? Math.max(0, Math.min(100, (100 * x) / of)) : 0);
  const hero = [h("div", { class: "bd-hero" },
    h("div", { class: "bd-n" }, h("span", null, "Consumido"), h("b", { class: "num" }, v(t, "kcal")), h("em", null, tg.kcal ? "objetivo " + fmt(tg.kcal) : "kcal")),
    h("span", { class: "bd-op" }, "−"),
    h("div", { class: "bd-n" }, h("span", null, "Gasto"), h("b", { class: "num" }, gTot(st) == null ? "?" : fmt(gTot(st))), h("em", null, nw ? "por ahora" : en.complete ? "estimado" : "faltan datos")),
    h("span", { class: "bd-op" }, "="),
    h("div", { class: "bd-n bal " + (bal == null ? "" : bal < 0 ? "def" : "sup") }, h("span", null, "Balance"), h("b", { class: "num" }, bal == null ? "?" : signed(bal)),
      h("em", null, nw || balGoal == null ? (bal == null ? "—" : bal < 0 ? "déficit" : bal > 0 ? "superávit" : "equilibrio") : "objetivo " + signed(balGoal))))];
  // Lo comido: lo que llevas de cada macro y una marca con su objetivo debajo
  const macroRow = (k, name, f, goal) => {
    const val = t[f] || 0, top = goal || 0, scale = Math.max(top * 1.25, val, 1);
    const diff = !kc || !top ? null : val - top;
    const dTxt = diff == null || k === "c" ? "" : Math.abs(diff) < 1 ? "✓" : signed(diff);
    return h("div", { class: "bd-m " + k },
      h("div", { class: "bd-mh" }, h("span", { class: "bd-chip " + k }, name[0]),
        h("span", { class: "bd-mn" }, h("b", { class: "num" }, v(t, f) + " g"), " ", h("span", null, name.toLowerCase())),
        h("span", { class: "bd-d num " + (!dTxt ? "" : (k === "p" && diff < -0.5) || (k === "g" && Math.abs(diff) > 0.15 * top) ? "off" : "ok") }, dTxt)),
      h("div", { class: "bd-bar" }, h("i", { style: { width: pct(val, scale) + "%" } }),
        top ? h("span", { class: "mark", style: { left: pct(top, scale) + "%" } }) : null),
      top ? h("div", { class: "bd-goal-l" }, h("span", { style: { left: pct(top, scale) + "%" } }, "objetivo " + fmt(top))) : null);
  };
  const meals = MEALS.map(([m, l]) => [l, (st.meals[m] && st.meals[m].totals && st.meals[m].totals.kcal) || 0, (st.meals[m] && st.meals[m].totals) || {}]).filter((x) => x[1] > 0).map((x, i) => [...x, i]);
  // Arriba: cuánto es aproximado y los macros; debajo, lo comido por comidas y lo gastado
  const apx = st.approx_kcal && kc ? h("div", { class: "bd-apx2" },
    h("b", { class: "num bd-apx2-n" }, Math.round(pct(st.approx_kcal, kc)) + " %"),
    h("div", { class: "grow" }, h("div", { class: "bd-apx2-t" }, "de lo que has comido es aproximado"),
      h("div", { class: "bd-apx2-s" }, `${fmt(st.approx_kcal)} kcal de comidas fuera o productos sin etiqueta. Al ponerles la etiqueta se corrige en todos los días.`))) : null;
  const eaten = h("div", { class: "bd-sec" },
    h("div", { class: "bd-st" }, h("span", { class: "grow" }, "Lo que has comido"),
      tg.kcal ? h("span", { class: "bd-left" + (kc > tg.kcal * 1.05 ? " over" : "") }, kc > tg.kcal ? `+${fmt(kc - tg.kcal)} de más` : closed ? `${fmt(tg.kcal - kc)} por debajo` : `quedan ${fmt(tg.kcal - kc)}`) : null,
      h("span", { class: "num bd-tot" }, h("b", null, v(t, "kcal")), tg.kcal ? h("span", { class: "faint" }, " / " + fmt(tg.kcal) + " kcal") : " kcal")),
    h("div", { class: "bd-macros" },
      macroRow("p", "Proteína", "protein_g", tg.protein_g), macroRow("c", "Carbohidratos", "carbs_g", tg.carbs_g), macroRow("g", "Grasas", "fat_g", tg.fat_mid_g)),
    (t.missing || []).length ? h("div", { class: "note warn" }, "Hay valores desconocidos: los totales son un mínimo.") : null,
    apx,
    meals.length ? h("div", { class: "bd-sub" }, "Por comidas") : null,
    meals.length ? h("div", { class: "bd-meals" }, h("div", { class: "bd-stack big" }, meals.map(([l, k, , i]) => h("i", { class: "m" + i, style: { flex: k }, "data-tip": `${l}\n${fmt(k)} kcal` }))),
      h("div", { class: "bd-parts" }, meals.map(([l, k, mt, i]) => h("div", { class: "bd-p" }, h("i", { class: "dot m" + i }),
        h("div", { class: "bd-pl" }, h("span", null, l), h("small", null, `P ${fmt(mt.protein_g || 0)} · C ${fmt(mt.carbs_g || 0)} · G ${fmt(mt.fat_g || 0)}`)),
        h("div", { class: "bd-pv num" }, h("b", null, fmt(k))))))) : h("div", { class: "faint sm" }, "Aún no has apuntado nada."));
  // Lo gastado
  const parts = [
    ["bmr", "Metabolismo basal", (en.missing_profile || []).length ? null : nw ? nw.bmr : en.bmr, (en.missing_profile || []).length ? "completa tu perfil en Ajustes" : nw ? `${fmt(en.bmr)} al día · ${kgf(en.weight_used_kg)} kg` : `en reposo · ${kgf(en.weight_used_kg)} kg`],
    ["neat", "Día a día", nw ? nw.neat : en.neat, (en.neat_set ? en.neat_source : en.neat_pending ? "normal hasta elegirlo al cerrar" : "normal") + (nw ? ` · ${fmt(en.neat)} al día` : "")],
    ["steps", "Pasos", en.steps_kcal, stepsSub(en.steps == null ? null : en.steps_effective, en.steps_in_activities)],
    ...(en.exercise.length ? en.exercise.map(exPart) : [["ex", "Entrenos", 0, "ninguno apuntado"]]),
    ["tef", "Digestión", en.tef, `${fmt((st.target && st.target.tef_pct || 0.1) * 100)} % de lo que llevas comido (${fmt(kc)})`],
  ];
  if (nw && nw.cal) parts.push(["cal", "Ajuste de la calibración", nw.cal, "según tus pesajes"]);
  const tot = gTot(st) || parts.reduce((a, p) => a + (p[2] || 0), 0) || 1;
  const burned = h("div", { class: "bd-sec" },
    h("div", { class: "bd-st" }, h("span", { class: "grow" }, nw ? "Lo que has gastado por ahora" : "Lo que has gastado"), h("span", { class: "num bd-tot" }, h("b", null, gTot(st) == null ? "?" : fmt(gTot(st))), " kcal")),
    h("div", { class: "bd-sub" }, "Por partes"),
    ...partsBlock(parts, (k) => k === "steps" && !closed ? h("button", { class: "btn sm", onclick: () => stepsSheet(st) }, "Añadir") : k === "neat" ? h("span", { class: "faint", style: { fontSize: "12.5px" } }, "por definir") : h("span", { class: "miss" }, "falta")));
  const closedNote = closed && c ? h("span", { class: "bd-closed-x", title: c.forced ? "Cerrado con datos incompletos" : "" }, icon("lock"),
    h("span", { class: "cx-l" }, tx(`Cerrado el ${dateLabel(c.closed_at.slice(0, 10), { day: "numeric", month: "short" })} a las ${c.closed_at.slice(11, 16)}` )),
    h("span", { class: "cx-s" }, tx(`${+c.closed_at.slice(8, 10)}/${+c.closed_at.slice(5, 7)} · ${c.closed_at.slice(11, 16)}` ))) : null;
  const obs = closed && c && c.summary && (c.summary.observations || []).length
    ? h("div", { class: "bd-sec" }, h("div", { class: "bd-st" }, "Observaciones del cierre"), h("ul", { class: "bd-obs" }, c.summary.observations.map((o) => h("li", null, o)))) : null;
  const eb = [dayNav(st, (st2) => energySheet(st2, null, esh)), hero, eaten, burned, obs,
    h("div", { class: "faint bd-foot" }, "El gasto es una estimación: tu metabolismo en reposo (según peso, altura, edad y sexo) + lo que te mueves en el día + tus pasos + tus entrenos + la digestión (10 % de lo que comes).")];
  const eopts = { titleExtra: closedNote }, et = closed ? "Resumen del día" : "Desglose del día";
  const efoot = st._nav || location.hash.startsWith("#/progress") ? null : [h("span", { class: "grow" }),
    h("button", { class: "btn sm", onclick: () => { for (const c_ of [...OPEN_SHEETS]) c_(); histIdle(() => { S.openMore = "comida"; location.hash = "#/progress"; }); } }, "Ver todo en Evolución")];
  const esh = sh0 ? (sh0.set(et, eb, efoot, eopts), sh0) : sheet(et, eb, efoot, eopts);
  if (focus === "gasto") setTimeout(() => { const b = esh.el.querySelector(".sheet-b"); if (b && burned.isConnected) b.scrollTo({ top: b.scrollTop + burned.getBoundingClientRect().top - b.getBoundingClientRect().top - 8, behavior: "smooth" }); burned.classList.add("bd-focus"); }, 120);
}
function energyTable(en, balance) {
  const r = (a, b, c) => h("tr", null, h("td", null, a, c ? h("span", { class: "faint" }, " · " + c) : null), h("td", { class: "num" }, b));
  return h("div", { class: "energy" }, h("table", null,
    (en.missing_profile || []).length ? r("Metabolismo basal (BMR)", h("span", { class: "miss" }, "falta"), "completa en Ajustes: " + en.missing_profile.join(", "))
      : r("Metabolismo basal (BMR)", fmt(en.bmr), `${kgf(en.weight_used_kg)} kg, ${en.weight_source}`),
    r("Efecto térmico (TEF)", fmt(en.tef), "10 % de lo ingerido"),
    r("NEAT sin pasos", fmt(en.neat), en.neat_source),
    r("Pasos", en.steps_kcal == null ? h("span", { class: "miss" }, "falta") : fmt(en.steps_kcal),
      en.steps == null ? null : (en.steps_in_activities ? `${fmt(en.steps_effective)} pasos sin contar los ${fmt(en.steps_in_activities)} del entreno` : `${fmt(en.steps_effective)} pasos`)),
    ...en.exercise.map((x) => r("Ejercicio: " + x.type, fmt(x.kcal), x.source.startsWith("estimado") ? "neto, estimado" : x.source)),
    en.calibration && en.calibration.ajuste_kcal ? r("Calibración de la base", signed(en.calibration.ajuste_kcal), "según tus pesajes") : null,
    h("tr", { class: "tot" }, h("td", null, "Gasto total estimado"), h("td", { class: "num" }, fmt(en.total))),
    h("tr", null, h("td", null, "Balance estimado"), h("td", { class: "num" }, signed(balance)))),
    h("div", { class: "faint", style: { marginTop: "6px" } }, "Estimación, no medición. ", en.method));
}

function bodyStrip(st) {
  const day = st.day, closed = st.status === "cerrado", en = st.energy;
  const el = h("input", { class: "inline num", inputMode: "decimal", placeholder: day.weight_kg == null && st.weight_interp != null ? kgf(st.weight_interp) : "—", value: day.weight_kg == null ? "" : String(day.weight_kg).replace(".", ","), disabled: closed });
  el.addEventListener("keydown", (e) => { if (e.key === "Enter") el.blur(); });
  // «kg» pegado al número: ancho según lo escrito (las cifras miden ~1ch; la coma y el punto, mucho menos)
  const fit = () => { const t = el.value || el.placeholder || "—";
    if (!el.isConnected) { el.style.width = Math.max(1.6, [...t].reduce((a, c) => a + (/[0-9]/.test(c) ? 1 : /[,.]/.test(c) ? 0.4 : 0.9), 0) + 0.3) + "ch"; return; }
    const c = getComputedStyle(el), m = h("span", { style: { position: "absolute", visibility: "hidden", whiteSpace: "pre", fontFamily: c.fontFamily, fontSize: c.fontSize,
      fontWeight: c.fontWeight, letterSpacing: c.letterSpacing, fontVariantNumeric: c.fontVariantNumeric } }, t);
    document.body.append(m); el.style.width = Math.ceil(m.getBoundingClientRect().width + 2) + "px"; m.remove(); };
  el.addEventListener("input", fit); fit(); requestAnimationFrame(fit);
  el.addEventListener("change", async () => {
    const n = parseNum(el.value);
    if (Number.isNaN(n)) { toast("Valor no válido", { error: true }); return; }
    if ((day.weight_kg ?? null) === n) return;
    await act(() => api("PUT", "/api/days/" + st.date, { weight_kg: n }), "Peso guardado").catch(() => { el.value = day.weight_kg ?? ""; });
  });
  el.addEventListener("click", (e) => e.stopPropagation());
  const scale = !!(S.pasos || {}).bascula && !((S.pasos || {}).off || []).includes("bascula");  // báscula conectada: el peso llega solo y no se toca a mano
  const weight = h("div", { class: "stat clickable", onclick: () => weightSheet(st) },
    h("div", { class: "lbl" }, h("span", null, h("span", { class: "sic w" }, "⚖"), "Peso"),
      scale ? h("span", { class: "lnk" }, "Ver") : S.me && !closed ? h("button", { class: "lnk-btn", title: "Que los pesajes de tu báscula lleguen solos", onclick: (e) => { e.stopPropagation(); stepsConnectSheet("bascula"); } }, "🔗 Conectar") : null),
    scale ? (day.weight_kg == null ? (st.weight_interp != null
        ? h("div", { class: "v" }, h("span", { class: "interp", title: "Sin pesaje: estimado con tu último pesaje y lo que has comido y gastado desde entonces" }, kgf(st.weight_interp)), h("small", null, "kg"))
        : h("div", { class: "v none" }, h("small", null, "Aún sin pesaje")))
        : h("div", { class: "v" }, h("span", null, kgf(day.weight_kg)), h("small", null, "kg")))
      : h("div", { class: "v" }, el, h("small", null, "kg")),
    day.weight_kg == null ? (st.weight_interp != null ? h("div", { class: "s" }, "estimado") : null) : h("div", { class: "s" }, "báscula"));
  // Pasos: conectados al móvil → solo «Ver» (ficha con estadísticas); si no, se apuntan a mano y se ofrece conectar
  const auto = !!(S.pasos || {}).conectado && !((S.pasos || {}).off || []).includes("pasos");
  const skc = day.steps != null && en.steps_kcal != null ? kcChip(en.steps_kcal, "de los pasos") : null;
  const steps = h("div", { class: "stat clickable", onclick: auto ? () => stepsStatsSheet(st) : closed ? null : () => stepsSheet(st) },
    h("div", { class: "lbl" }, h("span", null, h("span", { class: "sic s" }, "👟"), "Pasos"),
      auto ? h("span", { class: "lnk" }, "Ver") : closed ? null : S.me ? h("button", { class: "lnk-btn", onclick: (e) => { e.stopPropagation(); stepsConnectSheet(); } }, "🔗 Conectar")
        : h("span", { class: "lnk" }, day.steps == null ? "+ Añadir" : "Editar")),
    day.steps == null ? h("div", { class: "v none" }, h("small", null, auto ? "Aún sin datos" : "Sin registrar"))
      : h("div", { class: "v sv" }, h("span", null, fmt(day.steps)), h("small", null, "pasos"), skc),
    day.steps != null && en.steps_in_activities ? h("div", { class: "s" }, `${fmt(en.steps_in_activities)} del entreno`) : null,
    st.steps_hours ? blockBars(st.steps_hours, st.date === st.today, en) : null);
  const ws = st.workouts || [];
  // entrenos que ha detectado el móvil y faltan por subir (cada uno por separado: puede haber uno subido y otro no)
  const pend = [...new Map((st.sessions || []).filter((x) => !x.registrada).map((x) => [x.grupo ?? x.inicio, x])).values()];
  const trainOn = !!(S.pasos || {}).entreno_ultimo && !((S.pasos || {}).off || []).includes("entreno");
  const other = st.activities.filter((a) => !ws.some((w) => w.activity_id === a.id));
  const kc = (id) => fmt((en.exercise.find((x) => x.id === id) || {}).kcal);
  const sl = st.sleep;
  const sleepRow = sl ? h("button", { class: "sleeprow", onclick: () => sleepSheet(st.date) }, h("span", { class: "sic sl" }, "☾"), h("span", null, "Sueño"),
    h("b", { class: "num" }, hmDur(sl.dormido_min)), h("span", { class: "faint" }, `${sl.inicio}–${sl.fin}` + (sl.siesta_min ? ` · siesta ${sl.siesta_min < 60 ? sl.siesta_min + " min" : hmDur(sl.siesta_min)}` : "")), h("span", { class: "grow" }),
    h("span", { class: "slpts " + slLevel(sl.puntos)[0] }, `${sl.puntos} · ${slLevel(sl.puntos)[1]}`), icon("right")) : null;
  const train = h("div", { class: "stat clickable", onclick: () => trainingDaySheet(st) },
    h("div", { class: "lbl" }, h("span", null, h("span", { class: "sic e" }, "🏋"), "Entreno"),
      pend.length && !ws.length ? h("span", { class: "det-badge", title: pend.map((x) => `${x.inicio}–${x.fin} · ${x.minutos} min`).join("\n") }, h("span", { class: "det-i" }, "!"), h("span", { class: "det-bt" }, pend.length > 1 ? `Faltan ${pend.length}` : ws.length ? "Falta 1" : "Falta subirlo")) : ws.length ? h("span", { class: "lnk" }, "Ver") : S.me && !closed && !trainOn ? h("button", { class: "lnk-btn", title: "Que se sepa solo cuándo entrenas", onclick: (e) => { e.stopPropagation(); stepsConnectSheet("entreno"); } }, "🔗 Conectar") : null),
    h("div", { class: "acts" }, ws.length || other.length
      ? [...ws.map((w) => h("div", { class: "a wk wk-hoy" },
          // Igual que en Entreno: el nombre (hasta dos líneas), la descripción y debajo las pastillas con la duración y las series
          h("div", { class: "wk-t2" }, w.title),
          w.notes ? h("div", { class: "wk-d" }, w.notes) : null,
          h("div", { class: "wk-chips" }, upsChip(w), w.prs_count ? h("span", { class: "prc", title: "Récords batidos en este entreno" }, icon("trophy"), tx(String(w.prs_count))) : null,
            w.activity_id ? kcChip((en.exercise.find((x) => x.id === w.activity_id) || {}).kcal) : null,
            h("span", { class: "wk-x faint" }, [w.duration_min ? fmt(w.duration_min) + " min" : null, w.sets_count + " series"].filter(Boolean).join(" · "))))),
         // los detectados sin subir, como una línea más con su aviso (si hay entrenos subidos)
         ...pend.map((x) => h("div", { class: "det-l" }, h("span", { class: "det-i" }, "!"), h("b", null, x.titulo || ({ carrera: "Carrera", fuerza: "Fuerza", bici: "Bici" })[x.tipo] || "Entreno"),
           h("span", { class: "faint" }, `${x.inicio} · ${fmt(x.minutos)} min`), h("span", { class: "grow" }), h("span", { class: "det-lt" }, "Falta subirlo"))),
         ...other.map((a) => h("div", { class: "a" }, h("b", null, (ACT_TYPES.find((x) => x[0] === a.type) || [0, a.type])[1]), ` ${a.minutes ? fmt(a.minutes) + "′" : ""}`, h("span", { class: "faint" }, " · " + kc(a.id) + " kcal")))]
      : pend.length ? h("div", { class: "acts" }, pend.map((x) => h("div", { class: "a wk det" },
          h("div", { class: "wk-t" }, h("b", null, x.titulo || "Entreno")),
          h("div", { class: "wk-s det-s" }, `Empezó a las ${x.inicio}`, h("span", { class: "det-x" }, " · falta subirlo")))))
      : h("div", { class: "v none" }, h("small", null, day.rest_day === 1 ? "Descanso" : "Sin registrar"))));
  const strip = h("div", { class: "strip" }, weight, steps, train);
  return sleepRow ? h("div", null, strip, sleepRow) : strip;
}

// Mini gráfica del peso en Hoy: una línea gris de las 2 últimas semanas (pesajes con punto; los días sin pesaje, su estimación)
// ‹ día › en las fichas de un día (pasos, peso, desglose): el anterior o el siguiente sin salir de la ficha
// ‹ día › en las fichas del día: solo si se abrieron desde Evolución (desde Hoy ya se está en ese día)
// Barra ‹ día › de las fichas «por días»: tocando la fecha se abre el calendario para ir a cualquier día
function navBar(d, onGo) {
  const t = todayISO(), today = d >= t;
  const dp = h("input", { type: "date", class: "dh-pick", max: t, value: d, "aria-label": "Ir a un día", onchange: (e) => { const v = e.target.value; if (!v || v > t) { e.target.value = d; return; } onGo(v); } });
  return h("div", { class: "dnav" }, h("button", { class: "icon-btn round", "aria-label": "Día anterior", onclick: () => onGo(addDays(d, -1)) }, icon("left")),
    h("button", { class: "dnav-d", title: "Ir a un día", onclick: () => { try { dp.showPicker(); } catch (_) { dp.focus(); dp.click(); } } },
      icon("cal"), h("b", null, today ? "Hoy" : dateLabel(d, { weekday: "short", day: "numeric", month: "short" })), dp),
    h("button", { class: "icon-btn round", "aria-label": "Día siguiente", disabled: today, onclick: () => onGo(addDays(d, 1)) }, icon("right")));
}
function dayNav(st, reopen) {
  if (!st._nav) return null;
  return navBar(st.date, async (d2) => { if (d2 > st.today) return;
    try { const st2 = await api("GET", "/api/state?date=" + d2); st2._nav = true; reopen(st2); } catch (e) { toast(e.message, { error: true }); } });
}
async function weightSheet(st, sh0) {
  // Ficha del peso de ESE día (pesaje, hora, composición y otros pesajes del día) + la gráfica; lo demás, en Progreso
  let days = 30;
  const sub = dateLabel(st.date, { weekday: "long", day: "numeric", month: "long" });
  const sh = sh0 || sheet("Peso", h("div", { class: "muted" }, "Cargando…"), null, { wide: true });
  const draw = async () => {
    const P = await api("GET", `/api/progress?days=${days}&weeks=4`).catch(() => null);
    if (!P) return;
    const ws = P.weights, dayW = st.day.weight_kg, bodies = (P.body || []).filter((b) => b.date === st.date).sort((a, b) => (a.time || "").localeCompare(b.time || ""));
    const main = bodies.find((b) => dayW != null && b.weight_kg != null && Math.abs(b.weight_kg - dayW) < 0.05) || null;
    const others = bodies.filter((b) => b !== main && b.weight_kg != null);
    const w7 = ws.find((w) => w.date === st.date) || {}, prev = ws.find((w) => w.date === addDays(st.date, -7)) || {};
    const scale = !!(S.pasos || {}).bascula && !((S.pasos || {}).off || []).includes("bascula");
    const src = main ? ({ movil: "báscula", xiaomi: "báscula (captura)" }[main.source] || "a mano") : "a mano";
    const tiles = main ? bodyTiles(main) : [];
    sh.set("Peso", [dayNav(st, (st2) => weightSheet(st2, sh)),
      h("div", { class: "wday" },
        h("div", { class: "wday-v" }, dayW != null ? [h("b", { class: "num" }, kgf(dayW)), h("span", null, " kg")]
          : st.weight_interp != null ? [h("b", { class: "num interp" }, kgf(st.weight_interp)), h("span", null, " kg"), h("span", { class: "est-pill" }, "Estimado")] : h("span", { class: "muted" }, "Sin pesaje")),
        h("div", { class: "wday-s" }, dayW != null ? [main && main.time ? "a las " + main.time : null, src].filter(Boolean).join(" · ")
          : st.weight_interp != null ? (st.weight_est_fit ? "Sin pesaje ese día: lo comido y gastado desde el pesaje anterior, ajustado para encajar con el siguiente"
            : "Sin pesaje: tu último pesaje + lo que has comido y gastado desde entonces") : "Sin pesaje"),
        w7.avg7 != null ? h("div", { class: "wday-s" }, `Media de 7 días ${kgf(w7.avg7)} kg` + (prev.avg7 != null ? ` · ${signedKg(w7.avg7 - prev.avg7)} kg en 7 días` : "")) : null),
      tiles.length ? h("div", { class: "btiles six" }, tiles) : null,
      // Varios pesajes ese día: la lista con el que cuenta marcado (tocar el círculo lo cambia; tocar la fila, todos sus datos)
      others.length ? h("div", { class: "wlist" }, h("div", { class: "sec-t" }, "Pesajes del día", h("span", { class: "faint" }, " · el marcado cuenta para la media")),
        [main, ...others].filter(Boolean).sort((a, b) => (a.time || "").localeCompare(b.time || "")).map((b) => { const on = b === main;
          return h("div", { class: "wl-r" + (on ? " on" : "") },
            h("button", { class: "med-rd" + (on ? " on" : ""), "aria-label": "Peso del día", disabled: st.status === "cerrado" || on,
              onclick: async () => { await setDayWeight(b, true); weightSheet(await api("GET", "/api/state?date=" + st.date), sh); } }),
            h("button", { class: "wl-m", onclick: () => bodyDetailSheet(b) }, h("b", { class: "num" }, kgf(b.weight_kg) + " kg"),
              h("span", { class: "faint" }, [b.time, b.fat_pct != null ? fmt(b.fat_pct, 1) + " % grasa" : null].filter(Boolean).join(" · ")), h("span", { class: "grow" }), icon("right"))); })) : null,
      h("div", { class: "row", style: { margin: "14px 0 6px" } }, h("b", null, "Evolución"), h("span", { class: "grow" }),
        h("div", { class: "seg" }, [[7, "7 d"], [30, "30 d"], [90, "90 d"]].map(([d, l]) => h("button", { class: days === d ? "on" : "", onclick: () => { days = d; draw(); } }, l)))),
      h("div", { class: "card panel" }, weightChart(ws, P.body, st.date))],
      st._nav ? null : scale ? sheetFoot(`Último envío de la báscula: ${agoTxt(S.pasos.bascula)}`, null, undefined, undefined, "peso") : sheetFoot(null, "bascula", undefined, undefined, "peso"), { wide: true });
  };
  draw();
}

// Pasos por horas (cuando llegan del móvil): 24 barritas, la hora actual marcada
// Tarjeta pequeña: los pasos del día en 6 bloques de 4 horas
// Pasos de los entrenos repartidos por las horas del entreno, según los pasos de cada hora (la parte rayada de las barras)
function wkHours(en, hrs) {
  const wkH = Array(24).fill(0);
  for (const x of ((en && en.steps_workouts) || []).filter((x) => x.steps > 0)) {
    if (!x.start_time || !x.duration_min) continue;
    const t0 = +x.start_time.slice(0, 2) * 60 + +x.start_time.slice(3, 5), t1 = t0 + x.duration_min;
    const ov = hrs.map((v, i) => Math.max(0, Math.min(t1, (i + 1) * 60) - Math.max(t0, i * 60)) / 60 * (v || 0));
    const tot = ov.reduce((a, b) => a + b, 0);
    if (tot > 0) ov.forEach((o, i) => { wkH[i] = Math.min(hrs[i], wkH[i] + (x.steps * o) / tot); });
  }
  return wkH;
}
function blockBars(hrs, today, en) {
  const wkH = wkHours(en, hrs), sum = (a, x) => x.slice(a, a + 4).reduce((p, q) => p + q, 0);
  const now = new Date().getHours(), B = [0, 4, 8, 12, 16, 20].map((a) => ({ a, v: sum(a, hrs), w: Math.round(sum(a, wkH)) }));
  const mx = Math.max(1, ...B.map((b) => b.v));
  return h("div", { class: "bbars" }, B.map((b) => {
    const fut = today && b.a > now, cur = today && now >= b.a && now < b.a + 4;
    return h("div", { class: "bb" + (fut ? " fut" : "") + (cur ? " now" : ""), "data-tip": `${b.a}:00–${b.a + 4}:00\n${fmt(b.v)} pasos` + (b.w > 0 ? `\n${fmt(b.w)} del entreno` : "") },
      h("i", { style: { height: (fut ? 6 : Math.max(b.v ? 10 : 4, (100 * b.v) / mx)) + "%" } }, b.w > 0 && b.v ? h("u", { style: { height: (100 * b.w) / b.v + "%" } }) : null));
  }));
}
// Pasos: datos comunes de las fichas (rachas, semanas, récords) a partir de /api/pasos/stats
async function stepsData(st, periodo) {
  return stepsPrep(await api("GET", "/api/pasos/stats?date=" + st.date + (periodo ? "&periodo=" + periodo : "")), st);
}
function stepsPrep(d0, st) {
  const d = { ...d0 };
  const goal = d.goal || 8000, byDate = Object.fromEntries(d.days.map((x) => [x.date, x.steps]));
  let cur = 0, k = byDate[st.date] >= goal ? st.date : addDays(st.date, -1);
  while (byDate[k] >= goal) { cur++; k = addDays(k, -1); }
  let bestStreak = 0, run = 0, prev = null;
  for (const x of d.days) { run = x.steps >= goal ? (prev && addDays(prev, 1) === x.date && run ? run + 1 : 1) : 0; prev = x.date; bestStreak = Math.max(bestStreak, run); }
  return Object.assign(d, { goal, byDate, streak: cur, bestStreak });
}
const agoTxt = (ts) => { if (!ts) return "—"; const m = Math.round((Date.now() - new Date(ts.replace(" ", "T"))) / 60000); if (Number.isNaN(m)) return "—"; return m < 1 ? "ahora" : m < 60 ? `hace ${m} min` : m < 1440 ? `hace ${Math.round(m / 60)} h` : dateLabel(ts.slice(0, 10), { day: "numeric", month: "short" }); };
// Pie común de las fichas que llegan del móvil: estado del último envío + Conexiones + Ver todo en Progreso
// Conectado: estado del último envío + Conexiones + Ver todo. Sin conectar: «Sin conectar» + Conectar (verde) + Ver todo.
// «Ver todo en Evolución» lleva a Evolución y abre el «Más» de lo mismo (pasos, peso…)
function sheetFoot(status, mode = null, label = "Ver todo en Evolución", hash = "#/progress", more = null) {
  const off = !!mode, go = () => { for (const c of [...OPEN_SHEETS]) c(); histIdle(() => { S.openMore = more || mode; location.hash = hash; }); };
  return [h("div", { class: "sfoot" },
    h("span", { class: "sf-st" + (off ? " off" : "") }, h("i", { class: "sf-dot" }), off ? "Sin conectar" : status),
    h("div", { class: "sf-b" },
      !S.me ? null : off ? h("button", { class: "btn sm primary", onclick: () => stepsConnectSheet(mode) }, icon("plug"), "Conectar")
        : h("button", { class: "btn sm", onclick: () => connectionsSheet() }, icon("plug"), "Conexiones"),
      label && !location.hash.startsWith(hash) ? h("button", { class: "btn sm", onclick: go }, label) : null))];
}
function stepsFooter(d) { return sheetFoot(`Último envío del móvil: ${agoTxt(d.last_received)}`, null, undefined, undefined, "pasos"); }
// Ficha de pasos del día (desde Hoy): objetivo, gasto, distancia, racha y el día por horas frente a tu media
async function stepsStatsSheet(st, sh0) {
  const sub = dateLabel(st.date, { weekday: "long", day: "numeric", month: "long" });
  const sh = sh0 || sheet("Pasos", h("div", { class: "muted" }, "Cargando…"), null, { wide: true, sub, key: "dia:pasos" });
  let d; try { d = await stepsData(st); } catch (e) { toast(e.message, { error: true }); sh.close(); return; }
  const en = st.energy, steps = st.day.steps || 0, today = st.date === st.today, now = new Date().getHours(), goal = d.goal;
  const hrs = d.hours || Array(24).fill(0), avg = d.avg_hours;
  const km = en.stride_m ? (Math.max(0, steps - (en.steps_in_activities || 0)) * en.stride_m) / 1000 : null;
  const accNow = hrs.slice(0, today ? now + 1 : 24).reduce((a, x) => a + x, 0), accAvg = avg ? avg.slice(0, today ? now + 1 : 24).reduce((a, x) => a + x, 0) : null;
  const diff = accAvg != null ? accNow - accAvg : null;
  const kv = (ic, l, v) => h("div", { class: "sh2-kv" }, h("span", null, h("span", { class: "kvi" }, icon(ic)), l), h("b", null, v));
  const goalSheet = () => {
    const inp = h("input", { class: "qty-in big num", inputMode: "numeric", value: String(goal) });
    const g = sheet("Objetivo de pasos", [h("div", { class: "steps-box" }, inp, h("div", { class: "faint" }, "pasos al día")),
      h("div", { class: "note" }, "Se usa para las rachas y los días cumplidos. 7.000–10.000 es lo habitual; mejor uno que puedas cumplir casi todos los días.")],
      [h("span", { class: "grow" }), h("button", { class: "btn primary lg", onclick: async () => { const n = parseNum(inp.value); if (!(n >= 1000)) return toast("Pon al menos 1.000", { error: true });
        await act(() => api("PUT", "/api/settings", { objetivo_pasos: String(Math.round(n)) }), "Objetivo guardado"); g.close(); sh.close(); stepsStatsSheet(st); } }, "Guardar")]);
    setTimeout(() => { inp.focus(); inp.select(); }, 60);
  };
  // Pasos de los entrenos (lo corrido y andado): se reparten entre las horas del entreno según los pasos de cada hora y se pintan
  // rayados encima de cada barra; el contador sigue con todos, pero esos no cuentan en el gasto por pasos (ya van en el entreno)
  const wkH = wkHours(en, hrs);
  const mx = Math.max(1, ...hrs);
  const hchart = h("div", { class: "sch" }, hrs.map((v, i) => {
    const fut = today && i > now, wv = Math.round(wkH[i]);
    return tip(h("div", { class: "sc" + (fut ? " fut" : "") + (!fut && !v ? " zero" : "") + (today && i === now ? " now" : "") },
      h("i", { style: { height: (fut || !v ? 0 : Math.max(3, (100 * v) / mx)) + "%" } }, wv > 0 ? h("u", { style: { height: (100 * wv) / v + "%" } }) : null)),
      `${String(i).padStart(2, "0")}:00–${String(i + 1).padStart(2, "0")}:00\n${fut ? "—" : fmt(v) + " pasos"}` + (wv > 0 ? `\n${fmt(wv)} del entreno` : ""));
  }));
  const wkSteps = en.steps_in_activities || 0;
  const nav = dayNav(st, (st2) => stepsStatsSheet(st2, sh));
  sh.set("Pasos", [nav,
    // Total grande, barra (liso = resto del día, rayado = entreno; si pasas del objetivo, la barra llega al final y una marca indica el objetivo) y los datos debajo
    (() => {
      const rest = Math.max(0, steps - wkSteps), scale = Math.max(steps, goal, 1), pc = (v) => (100 * v) / scale, over = steps > goal && goal > 0;
      return h("div", { class: "stp" },
        h("div", { class: "stp-top" },
          h("div", { class: "stp-n" }, h("b", { class: "num" }, fmt(steps)), h("span", null, "pasos")),
          h("div", { class: "stp-goal" },
            steps >= goal ? h("b", null, "Objetivo cumplido") : h("span", null, h("b", null, fmt(goal - steps)), " para el objetivo"),
            h("button", { class: "sgoal", title: "Cambiar el objetivo de pasos", onclick: goalSheet }, `de ${fmt(goal)}`, icon("edit")))),
        h("div", { class: "stp-bar2" },
          rest > 0 ? h("i", { class: "d" + (wkSteps ? "" : " end"), style: { width: `calc(${pc(rest)}% - ${wkSteps ? 1 : 0}px)` } }) : null,
          wkSteps ? h("i", { class: "e end" + (rest > 0 ? "" : " start"), style: { width: `calc(${pc(wkSteps)}% - ${rest > 0 ? 1 : 0}px)` } }) : null,
          over ? h("span", { class: "stp-mk", style: { left: `calc(${pc(goal)}% - 1px)` } }) : null),
        h("div", { class: "stp-ml" }, over ? h("span", { style: { left: pc(goal) + "%" } }, "Objetivo") : null),
        h("div", { class: "stp-stats" },
          wkSteps ? [
            h("div", null, h("span", null, h("i", { class: "stp-dot d" }), "Resto del día"), h("b", null, fmt(rest)), h("small", null, en.steps_kcal != null ? `≈ ${fmt(en.steps_kcal)} kcal` : "")),
            h("div", null, h("span", null, h("i", { class: "stp-dot e" }), "Entreno"), h("b", null, fmt(wkSteps)), h("small", null, "Gasto en el entreno"))]
            : [h("div", null, h("span", null, "Gasto"), h("b", null, en.steps_kcal != null ? `≈ ${fmt(en.steps_kcal)} kcal` : "—")), h("div")],
          h("div", { class: "r" }, h("span", null, "Distancia"), h("b", null, km != null ? `${fmt(km, 1)} km` : "—"))));
    })(),
    h("div", { class: "card panel flat" }, h("h3", { style: { margin: 0 } }, "Por horas"), hchart,
      h("div", { class: "sch-x" }, [0, 6, 12, 18, 24].map((x) => h("span", null, x + " h"))),
      wkSteps ? h("div", { class: "sch-wk" }, h("i"), h("span", null, h("b", null, `Del entreno: ${fmt(wkSteps)} pasos`), "")) : null),
  ], st._nav ? null : stepsFooter(d, sh), { wide: true });
}
// La semana (L–D) y las rachas y récords de siempre (para el «Más» de Pasos en Evolución)
function stepsRecords(st, d, RP) {
  const en = st.energy, goal = d.goal, byDate = d.byDate;
  const kmOf = (n) => (en.stride_m ? (n * en.stride_m) / 1000 : null);
  const wk0 = mondayOf(st.date), wkDays = [...Array(7)].map((_, i) => addDays(wk0, i));
  const wkSum = (m, n = 7) => [...Array(n)].reduce((a, _, i) => a + (byDate[addDays(m, i)] || 0), 0);
  const thisWk = wkSum(wk0), lastWkSame = wkSum(addDays(wk0, -7), Math.min(7, daysBetween(wk0, st.date) + 1));
  const weeks = {}; for (const x of d.days) { const m = mondayOf(x.date); weeks[m] = (weeks[m] || 0) + x.steps; }
  const bestWk = Object.entries(weeks).sort((a, b) => b[1] - a[1])[0];
  const best = d.days.reduce((b, x) => (!b || x.steps > b.steps ? x : b), null);
  const last30 = d.days.filter((x) => x.date > addDays(st.date, -30)), hit30 = last30.filter((x) => x.steps >= goal).length;
  const prevDays = d.days.filter((x) => x.date < st.date).slice(-7), avg7 = prevDays.length ? prevDays.reduce((a, x) => a + x.steps, 0) / prevDays.length : null;
  const dow = [...Array(7)].map(() => []); for (const x of d.days.filter((x) => x.date > addDays(st.date, -56) && x.date < st.date)) dow[(new Date(x.date + "T12:00").getDay() + 6) % 7].push(x.steps);
  const dowAvg = dow.map((a) => (a.length ? a.reduce((p, q) => p + q, 0) / a.length : null));
  const LD = ["L", "M", "X", "J", "V", "S", "D"];
  // El periodo elegido en Evolución (semana, mes, trimestre o año natural) y cómo va frente al anterior en el mismo punto
  const cmp = d.comparativa || (RP && RP.gran === "todo" ? { periodo: "todo", desde: RP.from, actual: Object.entries(byDate).reduce((a, [x, n_]) => a + (x <= st.today ? n_ || 0 : 0), 0), anterior: null }
    : { periodo: "semana", desde: wk0, actual: thisWk, anterior: lastWkSame || null });
  const K = cmp.periodo, MES = ["E", "F", "M", "A", "M", "J", "J", "A", "S", "O", "N", "D"];
  const dayTip = (x, v, fut) => `${dateLabel(x, { weekday: "long", day: "numeric", month: "short" })}\n${fut ? "—" : v != null ? fmt(v) + " pasos" : "sin datos"}`;
  let units, gl = null;
  if (K === "semana" || K === "mes") {
    const n = K === "semana" ? 7 : new Date(+cmp.desde.slice(0, 4), +cmp.desde.slice(5, 7), 0).getDate();
    units = [...Array(n)].map((_, i) => { const x = addDays(cmp.desde, i), v = byDate[x], fut = x > st.today;
      return { v: v || 0, ok: v >= goal, fut, cur: x === st.date, zero: !fut && !v, lab: K === "semana" ? LD[i] : [1, 10, 20, n].includes(i + 1) ? String(i + 1) : "", tip: dayTip(x, v, fut) }; });
    gl = goal;
  } else if (K === "trimestre") {
    const m0 = cmp.desde, y0 = +m0.slice(0, 4), me = +m0.slice(5, 7) + 2, end = `${y0}-${String(me).padStart(2, "0")}-${String(new Date(y0, me, 0).getDate()).padStart(2, "0")}`;
    units = []; let pm = null; for (let w = mondayOf(m0); w <= end; w = addDays(w, 7)) { const mi = +addDays(w, 3).slice(5, 7) - 1; let v = 0, nd = 0; for (let i = 0; i < 7; i++) { const x = addDays(w, i); if (x < m0 || x > end || x > st.today) continue; v += byDate[x] || 0; nd++; }
      units.push({ v, ok: nd && v >= goal * nd, fut: w > st.today, cur: w === mondayOf(st.date), zero: !v && w <= st.today, lab: mi !== pm ? (pm = mi, MES[mi]) : "",
        tip: `Semana del ${dateLabel(w, { day: "numeric", month: "short" })}\n${w > st.today ? "—" : fmt(v) + " pasos" + (nd ? ` · ${fmt(v / nd)} al día` : "")}` }); }
    gl = goal * 7;
  } else if (K === "todo") {  // todo: un mes por barra desde el primer dato
    units = []; for (let m = cmp.desde.slice(0, 7); m <= st.today.slice(0, 7); m = addDays(m + "-28", 7).slice(0, 7)) { let v = 0, nd = 0; for (const [x, n_] of Object.entries(byDate)) if (x.startsWith(m)) { v += n_ || 0; nd++; }
      const mi = +m.slice(5) - 1; units.push({ v, ok: false, fut: false, cur: m === st.today.slice(0, 7), zero: !v, lab: !units.length || mi === 0 ? m.slice(0, 4) : "",
        tip: `${cap1(new Date(+m.slice(0, 4), mi, 1).toLocaleDateString("es-ES", { month: "long", year: "numeric" }))}\n${fmt(v)} pasos` + (nd ? ` · ${fmt(v / nd)} al día` : "") }); }
  } else {
    const y = cmp.desde.slice(0, 4);
    units = MES.map((l, i) => { const m = `${y}-${String(i + 1).padStart(2, "0")}`; let v = 0, nd = 0; for (const [x, n_] of Object.entries(byDate)) if (x.startsWith(m) && x <= st.today) { v += n_ || 0; nd++; }
      const fut = m > st.today.slice(0, 7); return { v, ok: false, fut, cur: m === st.date.slice(0, 7), zero: !v && !fut, lab: l,
        tip: `${new Date(+y, i, 1).toLocaleDateString("es-ES", { month: "long" })}\n${fut ? "—" : fmt(v) + " pasos" + (nd ? ` · ${fmt(v / nd)} al día` : "")}` }; });
  }
  const wmx = Math.max(gl ? gl * 1.1 : 1, ...units.map((u) => u.v));
  const wchart = [h("div", { class: "swk" + (units.length > 8 ? " many" : "") }, gl ? h("span", { class: "sw-goal", style: { bottom: (100 * gl) / wmx + "%" } }) : null,
    units.map((u) => tip(h("div", { class: "sw" + (u.cur ? " cur" : "") + (u.ok ? " ok" : "") + (u.zero ? " zero" : "") }, h("i", { style: { height: (u.v ? Math.max(3, (100 * u.v) / wmx) : 0) + "%" } })), u.tip))),
    h("div", { class: "swk-x" + (units.length > 8 ? " many" : "") }, units.map((u) => h("em", { class: u.cur ? "cur" : "" }, u.lab)))];
  const wdiff = cmp.anterior != null ? cmp.actual - cmp.anterior : null;
  const isCur = cmp.hasta_hora != null || (RP ? RP.off === 0 : true);
  const FR = { semana: isCur ? "frente a la semana pasada" : "frente a la semana anterior", mes: isCur ? "frente al mes pasado" : "frente al mes anterior",
    trimestre: "frente al trimestre pasado", año: isCur ? "frente al año pasado" : "frente al año anterior" }[K] || "";
  const hastaTxt = cmp.hasta_hora != null ? `hasta hoy a las ${String(cmp.hasta_hora + 1).padStart(2, "0")}:00` : `hasta el ${dateLabel(st.date, { weekday: "long", day: "numeric" })}`;
  const dmx = Math.max(goal * 1.1, 1, ...last30.map((x) => x.steps));
  const dchart = last30.length > 1 ? h("div", { class: "sdays" }, h("span", { class: "sd-avg", style: { bottom: (100 * goal) / dmx + "%" } }),
    last30.map((x) => tip(h("i", { class: (x.date === st.date ? "cur" : "") + (x.steps >= goal ? " ok" : ""), style: { height: Math.max(3, (100 * x.steps) / dmx) + "%" } }),
      `${dateLabel(x.date, { weekday: "short", day: "numeric", month: "short" })}\n${fmt(x.steps)} pasos`))) : h("div", { class: "muted sm" }, "Sin datos todavía.");
  // Una fila por récord, todas iguales: icono, qué es (y cuándo, debajo) y el valor a la derecha
  const rec = (ic, l, v, sub_) => h("div", { class: "srow" }, h("span", { class: "srec-i" }, icon(ic)), h("div", { class: "srow-t" }, h("span", null, l), sub_ ? h("small", null, sub_) : null), h("b", { class: "num" }, v));
  return [
    h("div", { class: "sgrid" },
      h("div", { class: "card panel flat" }, h("div", { class: "row" }, h("h3", { style: { margin: 0 } }, RP ? (RP.all ? "Todo" : RP.label) : { semana: "Esta semana", mes: "Este mes", trimestre: "Este trimestre", año: "Este año" }[K]), h("span", { class: "grow" }),
          gl ? h("span", { class: "faint sm" }, `--- objetivo ${fmt(gl)}${K === "trimestre" ? " a la semana" : ""}`) : null),
        h("div", { class: "sw-tot" }, h("b", { class: "num" }, fmt(cmp.actual)), " pasos", kmOf(cmp.actual) != null ? h("span", { class: "faint" }, ` · ${fmt(kmOf(cmp.actual), 1)} km`) : null,
          wdiff != null ? tip(h("span", { class: "sw-d " + (wdiff >= 0 ? "up" : "down") }, `${wdiff >= 0 ? "+" : "−"}${fmt(Math.abs(wdiff))} ${FR}${isCur ? " a estas alturas" : ""}`),
            `${FR[0].toUpperCase() + FR.slice(1)}, en el mismo punto\nEste | ${fmt(cmp.actual)} (${isCur ? hastaTxt : "completo"})\nAnterior | ${fmt(cmp.anterior)}`) : null), wchart),
      h("div", { class: "card panel flat" }, h("h3", null, "Rachas y récords"), h("div", { class: "srows" },
        rec("flame", "Racha actual", d.streak ? `${d.streak} ${d.streak === 1 ? "día" : "días"}` : "0 días", `días seguidos con ${fmt(goal)} o más`),
        rec("medal", "Mejor racha", d.bestStreak ? `${d.bestStreak} ${d.bestStreak === 1 ? "día" : "días"}` : "—"),
        rec("trophy", "Mejor día", best ? fmt(best.steps) : "—", best ? dateLabel(best.date, { day: "numeric", month: "short" }) : null),
        rec("cal", "Mejor semana", bestWk ? fmt(bestWk[1]) : "—", bestWk ? "semana del " + dateLabel(bestWk[0], { day: "numeric", month: "short" }) : null),
        rec("bolt", "Mejor hora", d.best_hour ? fmt(d.best_hour.steps) : "—", d.best_hour ? `${d.best_hour.hour}:00 del ${dateLabel(d.best_hour.date, { day: "numeric", month: "short" })}` : null),
        rec("target", "Objetivo cumplido", `${hit30} de ${last30.length || 0}`, "últimos 30 días")))),
  ];
}
function hourBars(hrs, today) {
  const mx = Math.max(1, ...hrs), now = new Date().getHours();
  return h("div", { class: "hbars" }, hrs.map((v, i) => h("i", { class: (today && i === now ? "now" : "") + (today && i > now ? " fut" : ""), style: { height: Math.max(v ? 8 : 3, (100 * v) / mx) + "%" }, "data-tip": `${i}:00–${i + 1}:00\n${fmt(v)} pasos` })));
}
// Conectar con el móvil (pasos, báscula o entreno). Android: una app que escriba en Health Connect + «HC Webhook» (la misma
// para todo) que lo manda aquí. iPhone: Salud + Atajos (de momento, solo los pasos).
// Báscula Xiaomi (S400 con Xiaomi Home): no escribe en Health Connect; ScaleLauncher (gratis) la lee por Bluetooth y sí.
function xiaomiGuide() {
  const L = (href, t) => h("a", { href, target: "_blank", rel: "noopener" }, t, " ↗");
  const li = (...c) => h("li", null, ...c);
  return h("details", { class: "xg" }, h("summary", null, "¿Báscula Xiaomi? Paso a paso con ScaleLauncher"),
    h("ol", null,
      li(h("b", null, "Instala openScale"), " (Google Play) y crea tu usuario. No añadas la báscula en ella."),
      li(h("b", null, "Instala ScaleLauncher"), " (gratis): ", L("https://f-droid.org/es/packages/de.pritcloud.scalelauncher/", "F-Droid"), ". Lee la báscula y guarda en Health Connect."),
      li(h("b", null, "Apunta la MAC"), " de la báscula: Xiaomi Home → tu báscula → ⋯ → Ajustes → Sobre el dispositivo."),
      li(h("b", null, "Saca su token"), " (24 caracteres) en el ordenador con ", L("https://github.com/PiotrMachowski/Xiaomi-cloud-tokens-extractor", "Xiaomi-cloud-tokens-extractor"), ": inicias sesión con tu cuenta de Xiaomi y te lo da junto a la MAC. No se lo pases a nadie."),
      li(h("b", null, "Quita la báscula de Xiaomi Home"), " (⋯ → Eliminar dispositivo). No la reinicies de fábrica."),
      li(h("b", null, "En ScaleLauncher"), ": Scale → MAC y token. Permissions → «Allow openScale access» y «Start automatically after reboot»."),
      li(h("b", null, "Users"), ": tu sexo, fecha de nacimiento, altura, peso de referencia y desviación 3 kg; marca «Use Health Connect only for this user»."),
      li(h("b", null, "Health Connect"), ": marca «Transfer measurements» y pulsa «Allow write access»."),
      li(h("b", null, "Pulsa Monitor"), " y pésate. Desde ahí, cada pesaje llega solo.")));
}
// Clave del móvil (HC Webhook): una sola para pasos, báscula y entrenos. Se ve solo al generarla.
async function mobileKeySheet(onNew) {
  let info = await api("GET", "/api/movil").catch(() => ({})), tok = null;
  const sh = sheet("Clave del móvil", null);
  const gen = async () => { tok = (await api("POST", "/api/movil", {})).token; info = await api("GET", "/api/movil").catch(() => info); onNew && onNew(tok); draw(); };
  const draw = () => sh.set("Clave del móvil", [
    h("p", { class: "muted wz-p" }, "Es la clave que pones en «HC Webhook» (Android) o en «Conduit» (iPhone). Una sola sirve para pasos, báscula y entrenos."),
    tok ? h("div", null, h("b", null, "Tu clave nueva"), h("div", { class: "faint sm" }, "Cópiala ahora: no se vuelve a mostrar. En Conduit va en el token; en HC Webhook, en el encabezado «Authorization»."), copyLine(tok))
      : info.configurado ? h("div", { class: "note" }, `Ya tienes una clave · creada ${whenTxt(info.clave_creada)}` + (info.ultimo ? ` · último uso ${whenTxt(info.ultimo)}` : " · aún sin usar"))
        : h("div", { class: "note" }, "Aún no tienes clave."),
  ], info.configurado || tok ? [
    h("button", { class: "btn ghost sm danger", onclick: async () => { if (!confirm("¿Borrar la clave? Dejarán de llegar pasos, pesajes y entrenos hasta que pongas otra.")) return; await api("DELETE", "/api/movil"); info = await api("GET", "/api/movil").catch(() => ({})); tok = null; draw(); } }, "Borrar"),
    h("span", { class: "grow" }),
    h("button", { class: "btn sm", onclick: async () => { if (!confirm("¿Generar una nueva? La actual dejará de funcionar y tendrás que cambiarla en HC Webhook.")) return; await gen(); } }, "Generar una nueva"),
  ] : [h("span", { class: "grow" }), h("button", { class: "btn primary", onclick: gen }, "Generar clave")]);
  draw();
}
const whenTxt = (s) => s ? dateLabel(s.slice(0, 10), { day: "numeric", month: "short" }) + (s.length > 11 ? " · " + s.slice(11, 16) : "") : "";
// Móvil: una sola conexión. En Android, Health Connect + «HC Webhook»; en iPhone, Apple Salud + «Conduit».
// Las dos mandan a la misma dirección con la misma clave; dentro se elige qué llega (pasos, báscula, entrenos).
const PLAT_NAME = { ios: "Apple Salud", android: "Health Connect" };
const uaPlat = () => /iPhone|iPad/.test(navigator.userAgent) ? "ios" : /Android/.test(navigator.userAgent) ? "android" : null;
const movilPlat = (info) => (info && info.plataforma) || uaPlat();
const stepsConnectSheet = () => mobileSheet();
async function mobileSheet(forced) {
  let info = await api("GET", "/api/movil").catch(() => ({})), tok = null, os = forced || movilPlat(info), tm = null, howOpen = false;
  const sh = sheet("Móvil", null, null, { onClose: () => { clearInterval(tm); loadPasos(); } });
  const step = (n, t, d, extra, ok) => h("div", { class: "ast" }, h("span", { class: "n" + (ok ? " ok" : "") }, ok ? "✓" : String(n)), h("div", null, h("b", null, t), d ? h("div", { class: "muted" }, d) : null, extra || null));
  const isOff = (k) => (info.off || []).includes(k);
  const toggle = async (k) => { await api("POST", "/api/movil", { off: k, desactivar: !isOff(k) }); info = await api("GET", "/api/movil").catch(() => info); draw(); };
  const reload = async () => { info = await api("GET", "/api/movil").catch(() => info); draw(); };
  const draw = () => {
    if (!os) {  // en el ordenador: primero qué móvil tiene
      return sh.set("Conectar tu móvil", [h("p", { class: "muted wz-p" }, "Para que tus pasos, pesajes y entrenos lleguen solos. ¿Qué móvil tienes?"),
        h("div", { class: "plat-pick" }, [["ios", "iPhone", "Apple Salud"], ["android", "Android", "Health Connect"]].map(([k, t, sub]) =>
          h("button", { class: "agent-btn", onclick: () => { os = k; draw(); } }, h("span", { class: "plat-ic" }, k === "ios" ? "📱" : "🤖"),
            h("span", { class: "ag-t" }, h("b", null, t), h("span", null, sub)), h("span", { class: "ag-go" }, icon("right")))))]);
    }
    const ios = os === "ios";
    // La clave, a secas (el servidor la acepta con o sin «Bearer»)
    const keyLine = tok ? copyLine(tok)
      : info.configurado ? h("div", { class: "faint sm" }, "La misma clave que ya usas. ", h("button", { class: "lnk-btn", onclick: () => mobileKeySheet(async (k) => { tok = k; await reload(); }) }, "¿La has perdido?"))
        : h("button", { class: "btn sm primary", onclick: async () => { tok = (await api("POST", "/api/movil", {})).token; await reload(); } }, "Generar mi clave");
    const url = copyLine(info.url || location.origin + "/api/hooks/salud");
    const last = ios ? info.ios_ultimo : info.ultimo || info.pasos_ultimo;
    const done = !!last && (info.plataforma ? info.plataforma === os : true);
    const ext = (href, t) => h("a", { class: "btn sm ext", style: { marginTop: "8px" }, href, target: "_blank", rel: "noopener" }, t, " ↗");
    const steps = ios ? [
      step(1, "Instala «Conduit Health Sync»", "Gratis. Al abrirla, deja que lea Salud.", ext("https://apps.apple.com/app/id6786544769", "App Store")),
      step(2, "En Conduit → Settings → Webhook", "Pega la dirección y tu clave:", h("div", { class: "mv-fields" }, url, keyLine)),
      step(3, "Activa los datos y pulsa «Test Connection»", "En Data Types: pasos, peso, grasa corporal, entrenos y, si tienes reloj, frecuencia cardíaca, sueño, HRV, oxígeno y respiración."),
    ] : [
      step(1, "Que tus apps guarden en Health Connect", "Reloj: su app (Zepp, Mi Fitness, Samsung Health…) → Health Connect, todo activado. Pasos: el reloj o el móvil. Báscula: su app. Entrenos: Hevy → Ajustes → Integraciones.", xiaomiGuide()),
      step(2, "Instala «HC Webhook»", "Gratis, desde GitHub.", ext("https://github.com/mcnaveen/health-connect-webhook/releases/latest", "Descargar")),
      step(3, "En Webhooks → Añadir", "Pega la dirección, y la clave en el encabezado «Authorization»:", h("div", { class: "mv-fields" }, url, keyLine)),
      step(4, "Activa los datos", "Pasos (cada 15 min, «Contar una vez»), peso, grasa, masa magra, ósea, agua, metabolismo basal, sesiones de ejercicio y, si tienes reloj, frecuencia cardíaca, sueño, HRV, oxígeno, respiración y calorías."),
    ];
    const lastTxt = last && agoTxt(last) !== "—" ? agoTxt(last) : null;
    const status = h("div", { class: "mv-status" + (done ? " ok" : "") }, h("span", { class: "pc-dot " + (done ? "ok" : "off") }),
      done ? h("span", { class: "mv-st2 grow" }, h("b", null, "Conectado")) : h("span", null, "Aún no ha llegado nada: aquí pondrá «Conectado» con el primer envío."),
      done ? h("button", { class: "btn ghost sm mv-disc", onclick: async () => {
        if (!confirm("¿Desconectar el móvil? Se borra su clave y dejan de llegar los datos. Lo ya guardado se queda.")) return;
        await api("DELETE", "/api/movil"); info = await api("GET", "/api/movil").catch(() => ({})); tok = null; draw(); } }, "Desconectar") : null);
    const types = [["pasos", "👟", "Pasos", info.pasos_ultimo], ["bascula", "⚖", "Báscula", info.bascula], ["entreno", "🏋", "Entrenos", info.entreno_ultimo], ["reloj", "⌚", "Reloj: pulsaciones, sueño, oxígeno…", info.reloj_ultimo]];
    // Métrica a métrica: estado (Llegando / Parado / Sin datos), de qué app llega y el último dato; el interruptor de cada una
    // decide si se guarda (apagada, lo que llegue de ella se ignora). La app de origen va en cada fila: no hace falta una lista de fuentes aparte.
    const ST = { llegando: ["ok", "Llegando"], parado: ["warn", "Parado"], sin_datos: ["off", "Sin datos"], esperando: ["off", "Esperando datos"] };
    const mets = (info.metricas || []).filter((m) => m.estado !== "sin_datos" || ["pasos", "fc", "sueno", "hrv", "entreno", "bascula"].includes(m.k));
    const what = h("div", null, h("div", { class: "sec-t" }, "Qué llega"), h("div", { class: "mv-mets" }, mets.map((m) => {
      const off = isOff(m.k) || (!["pasos", "bascula", "entreno"].includes(m.k) && isOff("reloj")), [c, t] = off ? ["off", "Apagado"] : ST[m.estado];
      const org = [...new Set(m.origenes.map(appName))].join(" y ");
      const det = m.estado === "sin_datos" ? (m.k === "hrv" ? "tu reloj no la comparte" : "ninguna app lo escribe") : [org, m.cada, m.ultimo ? agoTxt(m.ultimo) : null].filter(Boolean).join(" · ");
      return h("label", { class: "mv-met" + (off ? " off" : "") }, h("span", { class: "pc-dot " + c }),
        h("span", { class: "grow" }, h("b", null, m.nombre), h("span", { class: "faint sm" }, h("span", { class: "mv-st " + c }, t), off || !det ? null : " · " + det)),
        h("input", { type: "checkbox", class: "mv-sw", checked: !off, onchange: () => toggle(m.k) })); })),
      h("div", { class: "faint sm mv-note" }, "Apagado: lo que llegue de ese dato no se guarda. Parado: llegaba y lleva tiempo sin llegar. Esperando datos: lo acabas de encender y aún no ha llegado nada nuevo."));
    const how = h("div", { class: "agent-steps simple" }, steps);
    sh.set(PLAT_NAME[os], [
      status,
      done ? what : how,
      done ? h("div", { class: "faint sm mv-note" }, (ios ? "Va solo: manda lo nuevo cuando usas el iPhone (bloqueado, Apple no deja leer Salud)." : "Va solo: cada 15 minutos.") + (lastTxt ? ` Último envío ${lastTxt}.` : "")) : null,
      !done ? h("div", { class: "faint sm mv-note" }, ios ? "¿Tienes Android? " : "¿Tienes iPhone? ",
        h("button", { class: "lnk-btn", onclick: () => { os = ios ? "android" : "ios"; tok = null; draw(); } }, ios ? "Health Connect" : "Apple Salud")) : null,
    ], null);
  };
  draw();
  tm = setInterval(async () => { const r = await api("GET", "/api/movil").catch(() => null);
    if (r && (r.ultimo !== info.ultimo || r.ios_ultimo !== info.ios_ultimo || r.bascula !== info.bascula || r.entreno_ultimo !== info.entreno_ultimo)) { info = r; draw(); refresh(); } }, 4000);
}
// Nombre de la app que escribió un dato en Health Connect / Salud
const appName = (o) => ({ "com.huami.watch.hmwatchmanager": "Zepp", "com.hevy": "Hevy", "com.google.android.apps.fitness": "Google Fit", "com.sec.android.app.shealth": "Samsung Health",
  "com.mi.health": "Mi Fitness", "com.xiaomi.wearable": "Mi Fitness", "com.fitbit.FitbitMobile": "Fitbit", "com.garmin.android.apps.connectmobile": "Garmin", "com.huawei.health": "Huawei Salud",
  "com.ouraring.oura": "Oura", "com.whoop.android": "Whoop", "com.withings.wiscale2": "Withings", "android": "Móvil", "phone": "Móvil", "com.xiaomi.hm.health": "Zepp Life", "com.huami.midong": "Zepp Life", "com.huami.watch": "Zepp" }[o]
  || (/xiaomi|mi\.health|miwear/i.test(o) ? "Mi Fitness" : /huami|zepp/i.test(o) ? "Zepp" : /iphone/i.test(o) ? "iPhone" : /apple.*watch|watch$/i.test(o) ? "Apple Watch" : /com\.apple\.health/i.test(o) ? "iPhone" : o.split(".").pop()));
// Hevy a través del agente: Salud no puede conectarse a Hevy (solo acepta apps dadas de alta por ellos); tu agente sí.
// Sale «Conectado» en cuanto el agente sube un entreno tal cual viene de Hevy (no con capturas).
// «Claude y ChatGPT»: los agentes que han avisado de que tienen Hevy
// Sirve para cualquier agente (Claude, ChatGPT, Codex, Gemini…): el logo de cada uno
const hevyVia = (d) => { const ks = Object.keys(d || {}).filter((k) => k !== "agente");
  if (!ks.length) return "tu agente";
  // Solo los logos (el nombre, al pasar por encima)
  return h("span", { class: "via-ag" }, ks.map((k) => h("span", { title: agentOf(k).n }, agentLogo(agentOf(k), 14)))); };
function hevyAgentSheet(ok, ags) {
  if (ok === undefined) ok = (S.pasos || {}).hevy_agente;
  if (!ags) ags = (S.pasos || {}).hevy_agentes || {};
  // Solo las instrucciones de los agentes que tiene conectados (si no hay ninguno, o no es ni Claude ni ChatGPT, las dos)
  const used = agentsUsed().map((t) => agentOf(t.agent || t.kind).k);
  let cl = used.some((k) => k.startsWith("claude")), gp = used.includes("chatgpt");
  if (!cl && !gp) cl = gp = true;
  const step = (n, t, d, done) => h("div", { class: "ast" }, h("span", { class: "n" + (done ? " ok" : "") }, done ? "✓" : String(n)), h("div", null, h("b", null, t), d ? h("div", { class: "muted" }, d) : null));
  sheet("Hevy en tu agente", [
    h("p", { class: "muted wz-p" }, "Así tu agente sube cada entreno con todas sus series y pesos, sin capturas. Si además tienes los entrenos conectados por Health Connect, lo sube él solo cuando habléis."),
    h("div", { class: "agent-steps simple" },
      step(1, "Añade Hevy a tu agente", [cl ? "En Claude: Personalizar → Conectores → busca Hevy → «Conectar»." : null, gp ? "En ChatGPT: Complementos → busca Hevy." : null,
        "Inicias sesión en hevy.com y pulsas «Permitir acceso». Gratis, no hace falta Hevy PRO."].filter(Boolean).join(" ")),
      step(2, "Abre un chat nuevo con tu agente", "Al empezar comprueba que ve tu Hevy y nos lo dice." + (gp ? (cl ? " En ChatGPT, " : " ") + (cl ? "escribe" : "Escribe") + " @Salud y @Hevy en el mensaje." : "")),
      step(3, "Listo", ok ? `Conectado · comprobado ${agoTxt(ok)}` : "Cuando lo compruebe, aquí pondrá «Conectado».", !!ok)),
    // Cada agente avisa por su cuenta: quién tiene Hevy y quién no lo ha dicho aún
    [...new Set(used)].length ? h("div", null, h("div", { class: "sec-t" }, "Tus agentes"),
      h("div", { class: "ag-list" }, [...new Set(used)].map((k) => { const ag = agentOf(k), t = ags[k] || (k.startsWith("claude") && ags["claude"]);
        return h("div", { class: "ag-item" }, agentLogo(ag, 28), h("div", { class: "grow" }, h("b", null, ag.n),
          h("div", { class: "faint" }, t ? `Tiene Hevy · avisó ${agoTxt(t)}` : "Aún no ha dicho si tiene Hevy (lo dice al empezar un chat)")),
          t ? h("span", { class: "ok-dot" }, "✓") : null); }))) : null,
  ], null);
}
// Conexiones (menú de tu nombre): agente, pasos, báscula y Hevy en un solo sitio.
// Pasos «conectados» si el móvil ha mandado tramos en las últimas 48 h; báscula, si ya ha llegado algún pesaje del móvil.
async function connectionsSheet() {
  const [info0, ws] = await Promise.all([S.me ? api("GET", "/api/movil").catch(() => ({})) : {}, api("GET", "/api/workouts?limit=1").catch(() => ({ workouts: [] }))]);
  let info = info0, tok = null;
  const lastW = (ws.workouts || [])[0];
  const fresh = (ts, h_) => ts && Date.now() - new Date(ts.replace(" ", "T")) < h_ * 3600e3;
  const sh = sheet("Conexiones", null, null, { onClose: () => loadPasos() });
  const draw = () => {
    const isOff = (k) => (info.off || []).includes(k);
    // Todas iguales: icono con su punto de estado (verde conectado, ámbar sin datos recientes, gris sin conectar), nombre corto, detalle y botón
    const row_ = (ic, t, state, sub_, btn) => h("div", { class: "pc-row" },
      h("span", { class: "pc-iw", title: { ok: "Conectado", warn: "Sin datos recientes", off: "Sin conectar" }[state] }, h("span", { class: "pc-i " + state }, ic), h("span", { class: "pc-dot " + state })),
      h("div", { class: "grow" }, h("div", { class: "pc-t" }, h("b", null, t)), h("div", { class: "faint sm" }, sub_)), btn);
    const off_ = (txt) => [h("span", { class: "pc-off" }, "Sin conectar"), " · " + txt];
    const unhevy = h("button", { class: "btn sm ghost", onclick: async () => {
      if (!confirm("¿Desconectar Hevy? Dejarás de ver aquí que tu agente lo tiene. Para que deje de usarlo, quita también el conector de Hevy en tu agente.")) return;
      await api("POST", "/api/hevy/agente", { conectado: false }); info = await api("GET", "/api/movil").catch(() => info); draw(); } }, "Desconectar");
    sh.set("Conexiones", [
      h("p", { class: "muted wz-p" }, "Lo importante es conectar tu agente, para apuntar por chat. Lo demás es opcional: solo hace que los datos lleguen solos."),
      h("div", { class: "pc-list" },
        S.me ? row_("✦", "Agente", agentConnected() ? "ok" : "off",
          agentConnected() ? S.me.agente.agents.map((t) => agentOf(t.agent || t.kind).n).join(", ") + " · para apuntar por chat" : off_("por chat"),
          h("button", { class: "btn sm ghost", onclick: () => connectAgent() }, agentConnected() ? "Gestionar" : "Conectar")) : null,
        S.me ? (() => { const pl = movilPlat(info), last = pl === "ios" ? info.ios_ultimo : info.ultimo || info.pasos_ultimo;
          const on = ["pasos", "bascula", "entreno"].filter((k) => !isOff(k)), names = { pasos: "pasos", bascula: "báscula", entreno: "entrenos" };
          const list = on.map((k) => names[k]).join(", ").replace(/, ([^,]*)$/, " y $1");
          return row_("📱", PLAT_NAME[pl] || "Móvil", last ? (fresh(last, 48) ? "ok" : "warn") : "off",
            last ? (list ? `Último envío ${agoTxt(last)}` : "Todo apagado") : off_("pasos, báscula y entrenos"),
            h("button", { class: "btn sm ghost", onclick: () => mobileSheet() }, last ? "Gestionar" : "Conectar")); })() : null,
        S.me ? row_("📋", "Hevy", info.hevy_agente ? "ok" : "off", info.hevy_agente ? ["Series y pesos, vía ", hevyVia(info.hevy_agentes)] : off_("series y pesos"),
          info.hevy_agente ? unhevy : h("button", { class: "btn sm ghost", onclick: () => hevyAgentSheet(info.hevy_agente, info.hevy_agentes) }, "Conectar")) : null),
    ], null);
  };
  draw();
}
const phoneConnSheet = connectionsSheet;
async function loadPasos() { if (!S.me) return; S.pasos = await api("GET", "/api/movil").catch(() => ({})); if (S.view === "hoy") render(); }
function stepsSheet(st) {
  const en = st.energy;
  const inp = h("input", { class: "qty-in big num", inputMode: "numeric", value: st.day.steps ?? "", placeholder: "0" });
  const kcalEl = h("div", { class: "steps-kcal" });
  const draw = () => {
    const n = parseNum(inp.value);
    if (!(n >= 0) || n === null) { kcalEl.textContent = " "; return; }
    const eff = Math.max(0, n - (en.steps_in_activities || 0));
    const km = eff * en.stride_m / 1000, kcal = km * en.weight_used_kg * en.kcal_per_kg_km;
    kcalEl.replaceChildren(h("b", { class: "num" }, "≈ " + fmt(kcal) + " kcal"), h("span", null, ` · ${fmt(km, 1)} km · gasto neto sobre reposo`));
  };
  inp.addEventListener("input", draw);
  const save = async () => {
    const n = parseNum(inp.value);
    if (n !== null && !(n >= 0)) return toast("Número no válido", { error: true });
    await act(() => api("PUT", "/api/days/" + st.date, { steps: n == null ? null : Math.round(n) }), "Pasos guardados"); sh.close();
  };
  inp.addEventListener("keydown", (e) => { if (e.key === "Enter") save(); });
  draw();
  const sh = sheet("Pasos", [h("div", { class: "steps-box" }, inp, h("div", { class: "faint" }, "pasos del día"), kcalEl),
    h("button", { class: "btn primary lg steps-save", onclick: save }, "Guardar"),
    h("div", { class: "note" }, `Zancada ${fmt(en.stride_m, 2)} m · ${kgf(en.weight_used_kg)} kg · ${String(en.kcal_per_kg_km).replace(".", ",")} kcal/kg/km. Si una sesión de carrera ya está en el contador, se descuenta para no contarla dos veces.`)],
    sheetFoot(null, "pasos"), { sub: dateLabel(st.date, { weekday: "long", day: "numeric", month: "long" }) });
  setTimeout(() => { inp.focus(); inp.select(); }, 60);
}

// Botones de un entreno detectado (los mismos en la ficha del entreno del día y al cerrar): asociar a uno subido, guardarlo con
// los datos del reloj (para quien no usa Hevy) o descartarlo. Descartar no borra pulsaciones ni pasos.
function detActions(id, ws, done) {
  const go = async (acc, body) => { await act(() => api("POST", `/api/sessions/${id}/${acc}`, body || {}), { descartar: "Descartado", asociar: "Asociado", importar: "Guardado" }[acc]); done && done(); };
  // «Unir a…»: cuando el reloj y Hevy son el mismo entreno pero no coinciden en la hora. Se elige de una lista cuál es.
  const asoc = ws && ws.length ? h("button", { class: "btn sm", onclick: () => {
    const sh = sheet("¿Con qué entreno lo unes?", [
      h("p", { class: "muted wz-p" }, "Si es el mismo entreno que uno ya subido (por ejemplo, empezaste tarde en Hevy), se unen: el aviso desaparece y las pulsaciones del reloj pasan a ese entreno."),
      h("div", { class: "unir-l" }, ws.map((w) => h("button", { class: "unir-r", onclick: async () => { sh.close(); await go("asociar", { workout_id: w.id }); } },
        h("span", { class: "grow" }, h("b", null, w.title), h("small", null, [w.start_time, w.duration_min ? fmt(w.duration_min) + " min" : null].filter(Boolean).join(" · "))),
        icon("right"))))], null, { center: true, key: "unir" }); } }, "Unir a…") : null;
  return h("div", { class: "det-g-a" }, asoc, h("button", { class: "btn sm", title: "Crea el entreno con lo que midió el reloj (duración y pulsaciones), sin Hevy", onclick: () => go("importar") }, "Guardar sin Hevy"),
    h("span", { class: "grow" }), h("button", { class: "btn sm ghost", onclick: () => go("descartar") }, "Descartar"));
}
async function trainingDaySheet(st) {
  const ws = st.workouts || [];
  const det = ((await api("GET", "/api/sessions?fecha=" + st.date).catch(() => null)) || {}).detectados || [];
  const pend = det.filter((g) => g.estado === "pendiente"), desc = det.filter((g) => g.estado === "descartada");
  if (ws.length === 1 && !pend.length && !desc.length) return workoutSheet(ws[0].id);
  const hv = await api("GET", "/api/hevy").catch(() => ({ configured: false }));
  const closed = st.status === "cerrado", rest = st.day.rest_day === 1;
  const trainOn = !!(S.pasos || {}).entreno_ultimo && !((S.pasos || {}).off || []).includes("entreno");
  const TT = { fuerza: "Fuerza", carrera: "Carrera", bici: "Bici", hiit: "HIIT", calistenia: "Calistenia", "natación": "Natación", yoga: "Yoga", entreno: "Entreno" };
  const doIt = async (g, acc, body) => { await act(() => api("POST", `/api/sessions/${g.id}/${acc}`, body || {}), "Recuperado"); sh.close(); };
  const detCard = (g) => {
    return h("div", { class: "det-g" },
      h("div", { class: "det-g-h" }, h("span", { class: "det-i" }, "!"), h("div", { class: "grow" }, h("b", null, g.titulo || TT[g.tipo] || "Entreno"),
        h("span", null, `${g.inicio}–${g.fin} · ${fmt(g.minutos)} min · ${g.origen}`))),
      closed ? null : detActions(g.id, ws, () => sh.close()));
  };
  const detBlock = pend.length || desc.length ? h("div", { class: "det-list" },
    pend.length ? h("div", { class: "det-st" }, pend.length > 1 ? `${pend.length} entrenos detectados sin subir` : "Entreno detectado sin subir") : null,
    ...pend.map(detCard),
    !pend.length && !ws.length ? h("div", { class: "det-how" }, hv.agente ? "Pendiente de subir desde Hevy" : "Pendiente de subir") : null,
    desc.length ? h("div", { class: "det-desc faint" }, `${desc.length === 1 ? "1 descartado" : desc.length + " descartados"}: ${desc.map((g) => g.inicio).join(", ")}`,
      closed ? null : h("button", { class: "lnk-btn", onclick: () => doIt(desc[0], "recuperar") }, "Recuperar")) : null) : null;
  const sh = sheet("Entreno", [
    ws.length ? h("div", { class: "list" }, ws.map((w) => h("div", { class: "item", onclick: () => workoutSheet(w.id) },
      h("div", { class: "nm" }, w.title), h("div", { class: "kc num" }, fmt(w.duration_min) + "′"), h("div", { class: "sub" }, [w.start_time, `${w.sets_count} series`, w.volume_kg ? `${fmt(w.volume_kg)} kg` : null].filter(Boolean).join(" · ")), h("div"))))
      : null, detBlock,
    ws.length || pend.length || desc.length ? null : false ? h("div", { class: "det-card" },
          h("div", { class: "det-src" }, h("span", { class: "det-i" }, "!"), `Detectado en ${pend[0].app || "tu móvil"} · falta subirlo`),
          pend.map((x) => h("div", { class: "det-w" }, h("div", { class: "det-t" }, x.titulo || "Entreno"),
            h("div", { class: "det-kv" }, [["Empieza", x.inicio], ["Duración", fmt(x.minutos) + " min"]].map(([k, v]) => h("div", null, h("span", null, k), h("b", { class: "num" }, v)))))),
          hv.agente
            ? h("div", { class: "det-how" }, "Pendiente de subir desde Hevy")
            : h("div", { class: "det-how" }, "Pendiente de subir", h("button", { class: "lnk-btn", style: { marginLeft: "8px" }, onclick: () => hevyAgentSheet() }, "Conectar Hevy")))
      : h("div", { class: "card empty flat" }, icon("dumbbell"), h("h3", null, rest ? "Día de descanso" : "Sin entreno"),
        h("p", { class: "muted" }, rest ? "Sin entreno este día." : "Sin registrar."),
        !closed ? h("button", { class: "btn", onclick: async () => { await act(() => api("PUT", "/api/days/" + st.date, { rest_day: !rest }), rest ? "Descanso quitado" : "Marcado como descanso"); sh.close(); } }, rest ? "Quitar descanso" : "Día de descanso") : null),
  ], trainOn ? sheetFoot(`Último entreno detectado: ${agoTxt(S.pasos.entreno_ultimo)}`, null, "Ir a Entreno", "#/training") : sheetFoot(null, "entreno", "Ir a Entreno", "#/training"),
  { sub: dateLabel(st.date, { weekday: "long", day: "numeric", month: "long" }) });
}

function importCsv() {
  const fi = h("input", { type: "file", accept: ".csv,.json,text/csv,application/json" });
  fi.addEventListener("change", async () => {
    const file = fi.files[0]; if (!file) return;
    toast("Importando…");
    try {
      const r = await api("POST", "/api/hevy/import-csv", { csv: await file.text() });
      toast(`Hevy: ${r.created} nuevos · ${r.updated} actualizados` + (r.errors.length ? ` · ${r.errors.length} con error` : ""));
      if (r.skipped.length) setTimeout(() => toast(`${r.skipped.length} en días cerrados: reábrelos para importarlos`, { error: true }), 2800);
      await refresh();
    } catch (e) { toast(e.message, { error: true }); }
  });
  fi.click();
}

async function hevySync(full) {
  toast("Sincronizando con Hevy…");
  try {
    const r = await api("POST", "/api/hevy/sync", { full: !!full });
    const x = r.result;
    toast(x.created || x.updated || x.deleted ? `Hevy: ${x.created} nuevos · ${x.updated} actualizados${x.deleted ? " · " + x.deleted + " borrados" : ""}` : "Hevy: sin cambios");
    if (x.skipped.length) setTimeout(() => toast(`${x.skipped.length} entreno(s) en días cerrados: reábrelos para importarlos`, { error: true }), 2800);
    await refresh();
  } catch (e) { toast(e.message, { error: true }); }
}

// Suplementos (productos con categoría «Suplemento» y dosis sin kcal): un bloque propio al final de Hoy, fuera de las comidas.
// Se apuntan como una entrada más (franja «otro»); al cerrar el día se pregunta por los que falten.
const suppPortion = (f) => { const ps = f.portions || [], du = f.default_unit || ""; return (du.startsWith("p:") && ps.find((p) => "p:" + p.id === du)) || ps.find((p) => p.is_default) || ps[0]; };
const isSupp = (f) => { const p = f && suppPortion(f); return !!(f && !f.deleted && !f.hidden && /suplement/i.test(f.category || "") && p && p.kcal != null && p.kcal < 20); };
// Día de fiesta: 🎉 en la cabecera del día (en el móvil solo el emoji). Hace que salgan los suplementos «de fiesta» ese día (se puede poner o quitar también con el día cerrado).
function partyBtn(st) {
  const on = !!(st.day && st.day.party);
  return h("button", { class: "party-btn" + (on ? " on" : ""), title: on ? "Día de fiesta" : "Marcar como día de fiesta",
    onclick: () => act(() => api("PUT", "/api/days/" + st.date, { fiesta: !on }), on ? "Ya no es día de fiesta" : "Día de fiesta 🎉") }, "🎉");
}
const nowHHMM = () => { const d = new Date(); return String(d.getHours()).padStart(2, "0") + ":" + String(d.getMinutes()).padStart(2, "0"); };
// Tocar: apunta una toma más hasta completar las del día (la B12 de fiesta son dos); con todas hechas, quita la última
async function suppToggle(st, x) {
  const ents = Object.values(st.meals).flatMap((m) => m.entries).filter((e) => e.food_id === x.id);
  const need = x.doses || 1;
  // Con todas las tomas hechas, tocar lo deja a cero (0 → 1/2 → hecha → 0…)
  if (ents.length >= need && ents.length) return act(async () => { for (const e of ents) await api("DELETE", "/api/entries/" + e.id); }, x.name + " desmarcado");
  const lab = x.dose_labels && x.dose_labels[ents.length];
  return act(() => api("POST", "/api/entries", { date: st.date, food_id: x.id, unit_key: x.portion_id ? "p:" + x.portion_id : "g", quantity: x.portion_id ? 1 : 5, meal: "otro",
    time: st.date === st.today ? nowHHMM() : null, ...(lab ? { note: lab } : {}) }), x.name + (lab ? " · " + lab : " apuntado"));
}
// Aviso arriba en Hoy: lo que tocaba a una hora que ya ha pasado y aún no está marcado
function suppReminders(st) {
  if (st.date !== st.today || st.status === "cerrado") return null;
  const taken = st.supplements_taken || {}, now = nowHHMM();
  const cnt = st.supplements_counts || {};
  const due = (st.supplements || []).filter((x) => x.due && x.supp_time && x.supp_notify && (cnt[x.id] || []).length < (x.doses || 1) && x.supp_time <= now);
  if (!due.length) return null;
  return h("div", { class: "remind-l" }, due.map((x) => h("div", { class: "remind" }, h("span", { class: "rm-ic" }, "💊"),
    h("div", { class: "grow" }, h("b", null, x.name), h("span", { class: "faint" }, `Tocaba a las ${x.supp_time} · ¿ya está?`)),
    h("button", { class: "btn sm rm-ok", onclick: () => suppToggle(st, x) }, "Marcar"))));
}
// Suplementos: solo los que tocan ese día (y los que ya has tomado); los demás, con «+ Otro»
function suppBlock(st, closed) {
  const pillId = st.ciclo && st.ciclo.pildora ? st.ciclo.pildora.id : null;
  const all = (st.supplements || []).filter((x) => x.id !== pillId);
  const taken = st.supplements_taken || {};
  if (!all.length) return null;
  const sups = all.filter((x) => x.due || x.id in taken), rest = all.filter((x) => !sups.includes(x));
  const foodOf = (id) => (S.catalog && S.catalog.foods || []).find((f) => f.id === id) || {};
  const cnt = st.supplements_counts || {}, nOf = (x) => (cnt[x.id] || []).length, full = (x) => nOf(x) >= (x.doses || 1);
  const nDue = sups.filter((x) => x.due).length, nTaken = sups.filter((x) => x.due && full(x)).length;
  const other = () => { const sh = sheet("Otro suplemento", h("div", { class: "list" }, rest.map((x) => { const fo = foodOf(x.id);
    return h("div", { class: "item b supp-it", onclick: async () => { sh.close(); await suppToggle(st, x); } }, mono(x.name, fo.category, fo.image),
      h("div", { class: "it-m" }, h("div", { class: "nm" }, h("span", { class: "ell" }, x.name)), h("div", { class: "sub" }, [x.dose, x.when_txt].filter(Boolean).join(" · "))),
      h("div", { class: "supp-ck" })); })), null, { sub: "No tocaban hoy" }); };
  const head = h("div", { class: "meal-h" }, h("h3", null, "Suplementos"), nDue ? h("span", { class: "mt num" }, `${nTaken} de ${nDue}`) : null,
    h("button", { class: "add-btn add sst-btn", title: "Constancia: qué días los has tomado", "aria-label": "Constancia", onclick: suppStatsSheet }, icon("bars"), h("span", null, "Constancia")),
    !closed && rest.length ? h("button", { class: "add-btn", onclick: other }, "+ Otro") : null);
  if (!sups.length) return closed ? null : h("div", { class: "meal supp-b" }, head);
  return h("div", { class: "meal supp-b" }, head, h("div", { class: "list" }, sups.map((x) => {
    const n = nOf(x), need = x.doses || 1, on = n >= need, fo = foodOf(x.id), times = cnt[x.id] || [];
    // Dos tomas (B12 de fiesta): «antes de salir ✓ 21:30 · al volver»
    const sub = on ? [x.dose, times.filter(Boolean).length ? "tomado a las " + times.filter(Boolean).join(" y ") : "tomado"]
      : x.dose_labels && x.due ? [x.dose, ...x.dose_labels.map((l, i) => i < n ? `${l} ✓${times[i] ? " " + times[i] : ""}` : l)] : [x.dose, x.when_txt];
    return h("div", { class: "item b supp-it" + (on ? " on" : "") + (n && !on ? " half" : ""), onclick: closed ? null : () => suppToggle(st, x) },
      mono(x.name, fo.category, fo.image),
      h("div", { class: "it-m" }, h("div", { class: "nm" }, h("span", { class: "ell" }, x.name)), h("div", { class: "sub" }, sub.filter(Boolean).join(" · "))),
      h("div", { class: "supp-ck" + (on ? " on" : n ? " half" : "") }, on ? icon("check") : n ? h("span", { class: "ck-n" }, `${n}/${need}`) : null));
  })));
}
// Constancia de los suplementos: calendario de las últimas semanas (tomado, faltó, no tocaba), % de 30 días y rachas
const SST_TXT = { ok: "tomado", half: "le faltó una toma", miss: "no lo tomaste", extra: "tomado (no tocaba)", off: "no tocaba", hoy: "toca hoy", none: "" };
async function suppStatsSheet() {
  const sh = sheet("Constancia", h("div", { class: "muted", style: { padding: "20px 0" } }, "Cargando…"), null, { sub: "Qué días has tomado cada suplemento" });
  try { const L = await api("GET", "/api/supplements/stats?days=56"); sh.set("Constancia", L.length ? [h("div", { class: "sst-l" }, L.map((x) => suppStatsCard(x, sh))), sstLegend()] : h("div", { class: "muted" }, "Aún no tienes suplementos."), null, { sub: "Qué días has tomado cada suplemento" }); }
  catch (e) { sh.set("Constancia", h("div", { class: "note warn" }, e.message), null); }
}
function suppStatsCard(x, sh) {
  const fo = (S.catalog && S.catalog.foods || []).find((f) => f.id === x.id) || {};
  const today = todayISO(), cells = x.days.filter((c) => c.s !== "none");
  const pctCls = x.pct30 == null ? "" : x.pct30 >= 85 ? " good" : x.pct30 >= 60 ? " mid" : " low";
  const facts = [x.streak ? `racha de ${x.streak} ${x.streak === 1 ? "día" : "días"}` : null, x.best > x.streak ? `mejor ${x.best}` : null,
    x.usual_time ? `sueles a las ${x.usual_time}` : null].filter(Boolean);
  // Semanas de lunes a domingo, desde la de su primer día
  const first = cells.length ? cells[0].date : today, by = Object.fromEntries(x.days.map((c) => [c.date, c]));
  const dow = (iso) => (new Date(iso + "T12:00").getDay() + 6) % 7;
  const grid = h("div", { class: "sst-cal" }, ["L", "M", "X", "J", "V", "S", "D"].map((d) => h("span", { class: "sst-wd" }, d)));
  for (let d = addDays(first, -dow(first)); d <= addDays(today, 6 - dow(today)); d = addDays(d, 1)) {
    const c = by[d], st = d > today ? "fut" : c ? c.s : "none", n = +d.slice(8);
    grid.append(h("span", { class: "sst-d " + st, title: `${dateLabel(d)}${SST_TXT[st] ? " · " + SST_TXT[st] : ""}`,
      onclick: st === "fut" || st === "none" ? null : () => { if (sh) sh.close(); goDay(d); } }, n === 1 ? h("b", null, dateLabel(d, { month: "short" }).replace(".", "")) : String(n)));
  }
  return h("div", { class: "sst" },
    h("div", { class: "sst-h" }, mono(x.name, fo.category || "Suplemento", x.image || fo.image),
      h("div", { class: "grow" }, h("b", null, x.name), h("span", { class: "faint" }, [x.dose, facts.join(" · ")].filter(Boolean).join(" · "))),
      x.supp_when === "manual" ? h("div", { class: "sst-pct num" }, String(x.days.filter((c) => c.n && c.date > addDays(today, -30)).length), h("small", null, "días en 30"))
        : h("div", { class: "sst-pct num" + pctCls }, x.pct30 == null ? "—" : x.pct30 + " %", h("small", null, x.due30 ? `${x.ok30} de ${x.due30} días` : "aún sin días"))),
    grid);
}
const sstLegend = () => h("div", { class: "sst-leg" }, [["ok", "Tomado"], ["half", "A medias"], ["miss", "Faltó"], ["off", "No tocaba"]].map(([k, l]) => h("span", null, h("i", { class: "sst-d " + k }), l)));
function suppStatsPanel(L) {
  if (!L || !L.length) return null;
  // En Progreso, una línea por suplemento (las últimas 4 semanas); el calendario entero, en su ficha
  const rows = L.filter((x) => x.supp_when !== "manual" || x.days.some((c) => c.n));
  return h("div", { class: "card panel" }, pgHead("Suplementos", "% de los días que tocaba", suppStatsSheet),
    h("div", { class: "sst-rows" }, rows.map((x) => { const fo = (S.catalog && S.catalog.foods || []).find((f) => f.id === x.id) || {};
      const pc = x.pct30, cls = pc == null ? "" : pc >= 85 ? " good" : pc >= 60 ? " mid" : " low";
      return h("button", { class: "sst-row", onclick: suppStatsSheet }, mono(x.name, fo.category || "Suplemento", x.image || fo.image),
        h("span", { class: "grow" }, h("b", null, x.name), h("span", { class: "sst-strip" }, x.days.slice(-28).map((c) => h("i", { class: "s-" + c.s, title: dateLabel(c.date) + (SST_TXT[c.s] ? " · " + SST_TXT[c.s] : "") })))),
        h("b", { class: "sst-pc num" + cls }, x.supp_when === "manual" ? x.days.filter((c) => c.n).length + " d" : pc == null ? "—" : pc + " %")); })));
}
// Resumen de una receta apuntada: lo que suma y sus alimentos (cada uno se abre); quitarla entera
function groupSheet(name, tpl, grp, tot, closed, itemEl) {
  const e0 = grp[0];
  const body = [
    nHead(tpl && tpl.image ? mono(name, "comida", tpl.image, true) : mono(name, "comida", null, true), name,
      [MEALS.find((m) => m[0] === e0.meal)[1], e0.time, `${grp.length} alimentos`].filter(Boolean).join(" · "), estOf(grp) ? bEst(true) : null),
    kcalBig(tot), macroTiles(tot),
    h("div", { class: "n-list" }, grp.map((x) => itemEl(x, true)))];
  const sh = sheet("Receta", body, closed ? null : [
    h("button", { class: "btn ghost danger", onclick: (ev) => confirmDel(ev, async () => {
      await act(async () => { for (const x of grp) await api("DELETE", "/api/entries/" + x.id); }, `${name} quitada`); sh.close(); }) }, "Quitar"),
    h("span", { class: "grow" }), h("button", { class: "btn", onclick: () => sh.close() }, "Cerrar")], { key: "grp" });
}
// Una comida del día: su nombre con lo que suma y una lista compacta (foto, nombre, cantidad y kcal); las recetas, en una fila que se despliega
// Debajo de cada alimento, siempre lo mismo: la cantidad («60 g», «1 lata», «2 × tortita»), sin notas internas de la medida
const cleanQty = (l) => { let x = (l || "").replace(/\s*\((?:volumen pendiente|sin gramaje|[^)]*pendiente[^)]*)\)/gi, "").replace(/\s+sin gramaje/gi, "").replace(/^1 × /, "1 ").replace(/^(\d+(?:[.,]\d+)?) × 1 /, "$1 × ").trim();
  return x && !/^[\d~½¼¾]|^media|^medio/i.test(x) ? "1 " + x : x; };
function mealBlock(st, meal, closed) {
  const supIds = new Set((st.supplements || []).map((x) => x.id));
  const supHide = new Set(Object.values(st.meals).flatMap((m) => m.entries).filter((e) => supIds.has(e.food_id)).map((e) => e.id));
  const m0 = st.meals[meal], m = supHide.size ? { ...m0, entries: m0.entries.filter((e) => !supHide.has(e.id)) } : m0;
  if (!m.entries.length && closed) return meal === "otro" ? null : h("div", { class: "n-meal" }, h("div", { class: "n-mh" }, h("h3", null, m.label)), h("div", { class: "n-empty" }, "Nada apuntado"));
  const head = h("div", { class: "n-mh" }, h("h3", null, m.label), m.entries.length ? h("span", { class: "k" }, chipsOf(m.totals), h("b", { class: "num" }, v(m.totals, "kcal")), h("small", null, "kcal")) : null);
  const addRow = (solo) => closed ? null : h("button", { type: "button", class: "n-add" + (solo ? " solo" : ""), onclick: () => addSheet(meal) }, h("i", null, icon("plus")), "Añadir");
  if (!m.entries.length) return h("div", { class: "n-meal" }, head, addRow(true));
  const foodOf = (id) => (S.catalog && S.catalog.foods || []).find((f) => f.id === id) || {};
  const itemEl = (e, child) => { const fo = foodOf(e.food_id), est = e.kind === "estimacion";
    const qty = est && e.unit_label === "ración estimada" ? "" : cleanQty(e.unit_label);
    return h("div", { class: "n-row click" + (child ? " kid" : ""), onclick: (ev) => { ev.stopPropagation(); closed ? entryInfo(e) : entrySheet(e); } },
      entryPhoto(e, fo),
      h("div", { class: "t" }, h("b", null, h("span", { class: "nm" }, fo.id && e.kind !== "estimacion" ? dname(fo) : e.name), estOf(e) ? bEst() : offMini(fo), e.qty_est && !est ? eyeB() : null),
        qty ? h("span", { class: "s" }, qty) : null),
      h("span", { class: "kc num" }, v(e, "kcal"), h("small", null, "kcal"))); };
  const list = h("div", { class: "n-list" });
  const es = m.entries;
  for (let i = 0; i < es.length; i++) {
    const e = es[i];
    if (!e.template_id) { list.append(itemEl(e)); continue; }
    const grp = [e];
    while (i + 1 < es.length && es[i + 1].template_id === e.template_id) grp.push(es[++i]);
    const tpl = (S.catalog && S.catalog.templates || []).find((t) => t.id === e.template_id);
    const tot = { missing: [] };
    for (const f of ["kcal", "protein_g", "carbs_g", "fat_g"]) {
      tot[f] = grp.reduce((a, x) => a + (x[f] || 0), 0);
      if (grp.some((x) => x[f] == null || (x.missing || []).includes(f))) tot.missing.push(f);
    }
    const key = e.date + ":" + e.template_id + ":" + e.id;
    S.openTpl = S.openTpl || {};
    const kids = h("div", { class: "n-kids" + (S.openTpl[key] ? "" : " hidden") }, grp.map((x) => itemEl(x, true)));
    // Tocar la fila: su resumen; la flecha: desplegar sus alimentos aquí mismo
    const tname = tpl ? tpl.name : "Receta";
    const chev = h("button", { type: "button", class: "n-chev", "aria-label": "Ver los alimentos", onclick: (ev) => { ev.stopPropagation(); S.openTpl[key] = !S.openTpl[key]; kids.classList.toggle("hidden"); row.classList.toggle("open"); } }, icon("right"));
    const row = h("div", { class: "n-row click" + (S.openTpl[key] ? " open" : ""), onclick: () => groupSheet(tname, tpl, grp, tot, closed, itemEl) },
      mono(tname, "comida", tpl && tpl.image),
      h("div", { class: "t" }, h("b", null, h("span", { class: "nm" }, tname), estOf(grp) ? bEst() : null), h("span", { class: "s" }, `${grp.length} ${grp.length === 1 ? "alimento" : "alimentos"}`)),
      h("span", { class: "kc num" }, v(tot, "kcal"), h("small", null, "kcal")), chev);
    list.append(row, kids);
  }
  if (!closed) list.append(addRow(false));  // día cerrado: sin «Añadir» (append(null) escribía «null»)
  return h("div", { class: "n-meal" }, head, list);
}

// --------------------------------------------------------- alta de comidas
function defUnit(f) {
  const us = f.units || [];
  return (f.default_unit && us.find((u) => u.key === f.default_unit)) || null;
}
function foodBasis(f) {
  if (isSupp(f)) { const p = suppPortion(f), u = (f.units || []).find((x) => x.key === "p:" + p.id); if (u) return [u.per, u.label]; }
  const du = defUnit(f);
  if (du && !["g", "ml"].includes(du.key)) return [du.per, du.label];
  if (f.per100) return [f.per100, "100 " + f.per100_unit];
  const u = (f.units || []).find((x) => x.key !== "x");
  return u ? [u.per, u.label] : [null, null];
}
function foodSub(f) {
  const [n, lbl] = foodBasis(f);
  if (!n) return "Sin datos nutricionales";
  return `${lbl} · ${v(n, "kcal")} kcal · ${v(n, "protein_g", 1)} P`;
}
// kcal + P/C/G en el mismo formato para todas las cards. La P se resalta según la densidad proteica (% de kcal).
function macroBadges(n, lbl) {
  if (!n) return h("div", { class: "mb none" }, "Sin datos");
  const pk = n.kcal ? (n.protein_g || 0) * 4 / n.kcal : 0;
  const pq = pk >= 0.3 ? "hi" : pk >= 0.15 ? "mid" : "lo";
  return h("div", { class: "mb" }, h("div", { class: "mb1" }, h("b", { class: "k" }, v(n, "kcal")), h("small", null, " kcal"), lbl ? h("span", { class: "per" }, " · " + lbl) : null),
    h("div", { class: "mchips num" }, h("i", { class: "p " + pq, title: n.kcal ? `${fmt(pk * 100)} % de las kcal vienen de proteína` : "" }, v(n, "protein_g", n.protein_g < 10 ? 1 : 0)),
      h("i", { class: "c" }, v(n, "carbs_g", n.carbs_g < 10 ? 1 : 0)), h("i", { class: "g" }, v(n, "fat_g", n.fat_g < 10 ? 1 : 0))));
}
// Fotos de productos y comidas: al tocarlas se ven en grande; ninguna imagen se arrastra
document.addEventListener("click", (e) => {
  const im = e.target.closest && e.target.closest(".pframe img, .food-head img");
  if (im && !im.closest(".tile, .ph-ed, .ph-big")) { e.preventDefault(); e.stopPropagation(); zoomImg(im.src); }
}, true);
document.addEventListener("dragstart", (e) => { if (e.target.tagName === "IMG") e.preventDefault(); });
// Foto en grande: una ficha más (se cierra tocando, con Esc o con el botón atrás del móvil, como todas)
function zoomImg(src) {
  const sh = sheet("", [h("img", { src, alt: "", onclick: () => sh.close() })], null, { cls: "zoom", key: "zoom" });
  sh.el.addEventListener("click", (e) => { if (e.target === sh.el || e.target.closest(".sheet-b")) sh.close(); });
}
// Favorito: una estrella (icono, no carácter) que queda centrada con el título
function favButton(on, onToggle, tipOn, tipOff) {
  const b = h("button", { type: "button", class: "fav-btn" + (on ? " on" : ""), title: on ? tipOn : tipOff, "aria-label": "Favorito" }, icon("star"));
  b.onclick = async () => { const nv = !b.classList.contains("on"); await onToggle(nv); b.classList.toggle("on", nv); b.title = nv ? tipOn : tipOff; };
  return b;
}
// Cabecera común de producto y comida habitual: foto pequeña (con cámara y quitar) y el nombre al lado, centrados
function edHead(nameIn, ph) { return h("div", { class: "ed-head" }, ph, h("div", { class: "grow" }, nameIn)); }
// Foto de un producto o comida habitual (la misma pieza en los dos editores): la miniatura abre su ficha con la foto en grande,
// «Cámara» (con linterna), «Galería» y «Eliminar». Mientras sube, un aviso en medio que no deja tocar nada.
// o: { name(), cat(), src(), credit?(), save(dataUrl), remove?(), blocked?() → texto si aún no se puede }
function photoField(o) {
  const box = h("div", { class: "ph-slot" }), fileIn = h("input", { type: "file", accept: "image/*", class: "hidden" });
  const use = async (url) => { const done = progress("Subiendo foto"); try { await o.save(url); } catch (e) { toast(e.message || "No se pudo guardar la foto", { error: true }); } finally { done(); draw(); } };
  fileIn.addEventListener("change", async () => {
    const file = fileIn.files[0]; fileIn.value = ""; if (!file) return;
    try { await use(await resizeImage(file, 800)); } catch (e) { toast(e.message || "Imagen no válida", { error: true }); }
  });
  const guard = (fn) => () => { const m = o.blocked && o.blocked(); if (m) return toast(m); fn(); };
  const draw = () => {
    const src = o.src(), alt = !src && o.fallback ? o.fallback().slice(0, 2) : [];
    const fr = alt.length ? h("div", { class: "pframe duo" + (alt.length > 1 ? " two" : "") }, alt.map((im) => h("img", { src: /^(\/|data:|https?:)/.test(im) ? im : "/" + im, alt: "" })))
      : photoFrame(o.name() || "?", o.cat(), src);
    fr.classList.add("pick");
    fr.onclick = (e) => { e.stopPropagation(); photoSheet(o.name(), o.cat(), src, guard(() => fileIn.click()), guard(() => cameraSheet(use)),
      src && src !== PH_LOADING && o.remove ? async () => { await o.remove(); draw(); } : null, o.credit && o.credit()); };
    box.replaceChildren(h("div", { class: "ph-ed" }, fr), fileIn);
  };
  draw();
  return { el: box, draw };
}
function photoSheet(name, cat, src, gallery, camera, remove, credit) {
  if (src === PH_LOADING) src = null;
  const s0 = src ? (/^(\/|data:|https?:)/.test(src) ? src : "/" + src) : null;
  const sh = sheet("Foto", [h("div", { class: "ph-big" }, s0 ? h("img", { src: s0, alt: "" }) : mono(name || "?", cat, null, true)),
    credit ? h("div", { class: "faint sm", style: { textAlign: "center", marginTop: "8px" } }, credit) : null],
    [remove ? h("button", { class: "btn ghost danger", onclick: async () => { sh.close(); await remove(); } }, "Eliminar foto") : null, h("span", { class: "grow" }),
      h("button", { class: "btn", onclick: () => { sh.close(); gallery(); } }, icon("image"), "Galería"),
      h("button", { class: "btn primary", onclick: () => { sh.close(); camera(); } }, icon("camera"), "Cámara")], { center: true, key: "foto" });
}
// Aviso en medio de la pantalla mientras se hace algo que tarda (subir una foto)
function progress(text) {
  const ov = h("div", { class: "prog-ov" }, h("div", { class: "prog-c" }, h("i", { class: "spin" }), text));
  document.body.append(ov); SAVING++;
  return () => { SAVING--; ov.remove(); };
}
// Linterna de la cámara (si el móvil la tiene)
function torchButton(getTrack) {
  let on = false;
  const b = h("button", { type: "button", class: "btn torch hidden", "aria-label": "Linterna" }, icon("bolt"), "Linterna");
  b.onclick = async () => { const tr = getTrack(); if (!tr) return; on = !on;
    try { await tr.applyConstraints({ advanced: [{ torch: on }] }); b.classList.toggle("on", on); } catch (e) { on = !on; toast("Esta cámara no tiene linterna", { error: true }); } };
  b.refresh = () => { const tr = getTrack(), cap = tr && tr.getCapabilities ? tr.getCapabilities() : null; b.classList.toggle("hidden", !(cap && cap.torch)); };
  return b;
}
// Cámara para hacer la foto de un producto (con linterna)
async function cameraSheet(onShot) {
  let stream = null;
  const video = h("video", { class: "scan-v", playsInline: true, muted: true, autoplay: true });
  const torch = torchButton(() => stream && stream.getVideoTracks()[0]);
  const shot = h("button", { class: "btn primary lg" }, icon("camera"), "Hacer foto");
  const sh = sheet("Hacer foto", [h("div", { class: "scan-w cam-w" }, video)], [torch, h("span", { class: "grow" }), shot],
    { full: true, key: "camara", onClose: () => { if (stream) stream.getTracks().forEach((t) => t.stop()); } });
  try {
    stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment", width: { ideal: 1920 }, height: { ideal: 1080 } } });
    video.srcObject = stream; await video.play(); torch.refresh();
  } catch (e) { sh.close(); toast("No se puede usar la cámara", { error: true }); return; }
  shot.onclick = () => {
    const k = Math.min(1, 800 / Math.max(video.videoWidth, video.videoHeight)), c = document.createElement("canvas");
    c.width = Math.round(video.videoWidth * k); c.height = Math.round(video.videoHeight * k);
    c.getContext("2d").drawImage(video, 0, 0, c.width, c.height);
    const url = c.toDataURL("image/jpeg", 0.85); sh.close(); onShot(url);
  };
}
function photoFrame(name, cat, img) {
  if (img === PH_LOADING) return h("div", { class: "pframe none" }, phLoading(true));
  const src = img ? (/^(\/|data:|https?:)/.test(img) ? img : "/" + img) : null;
  const fr = h("div", { class: "pframe" + (src ? "" : " none") });
  if (src) fr.append(h("img", { src, alt: "", class: "zoomable", onerror: () => fr.replaceChildren(mono(name, cat, null, true)) }),
    h("button", { type: "button", class: "pzoom", title: "Ver en grande", onclick: () => zoomImg(src) }, "⤢"));
  else fr.append(mono(name, cat, null, true));
  return fr;
}
function tilePhoto(name, cat, img) {
  if (img === PH_LOADING) return h("div", { class: "ph none" }, phLoading(true));
  const src = img ? (/^(\/|data:|https?:)/.test(img) ? img : "/" + img) : null;
  if (src) return h("div", { class: "ph" }, h("img", { src, alt: "", loading: "lazy", onerror: (e) => { e.target.replaceWith(mono(name, cat)); } }));
  return h("div", { class: "ph none" }, mono(name, cat, null, true));
}
// Suplemento en Comida: cuándo se toma (y a qué hora) y la dosis, en el hueco de las kcal
function suppLine(f) {
  const w = (SUPP_OPTS.find((x) => x[0] === (f.supp_when || "diario")) || [0, ""])[1].replace("Algunos días de la semana", "Algunos días").replace("Cuando yo lo apunte", "Cuando lo apuntes");
  const dose = ((f.portions || []).find((p) => p.is_default) || (f.portions || [])[0] || {}).label;
  return h("div", { class: "supp-ln" }, h("span", null, w + (f.supp_time ? " · " + f.supp_time.slice(0, 5) : "")), dose ? h("small", null, dose) : null);
}
function foodTile(f, onclick) {
  const cat = f.kind === "receta" ? "receta" : f.category;
  const [n, lbl] = foodBasis(f);
  const ph = tilePhoto(f.name, cat, f.image);
  if (isLbl(f) && isOffF(f)) ph.append(offBadge());
  return h("button", { class: "tile", onclick, type: "button" }, ph,
    h("div", { class: "tile-tx" }, h("div", { class: "tn" }, dname(f), isEstQ(f.status) && !isSupp(f) ? bEst() : offMini(f)), h("div", { class: "ts" }, f.kind === "receta" ? "Receta" : f.brand_label || f.brand || f.category || ""),
      isSupp(f) ? suppLine(f) : macroBadges(n, lbl)));  // los suplementos no llevan kcal ni macros: cuándo se toman y la dosis
}
function tplTile(t, onclick) {
  const imgs = t.image ? [t.image] : t.items.map((it) => (foodById(it.food_id) || {}).image).filter((x) => x && x !== PH_LOADING).slice(0, 2);
  const ph = imgs.length ? h("div", { class: "ph" + (imgs.length > 1 ? " duo" : "") }, imgs.map((im) => h("img", { src: /^(\/|https?:)/.test(im) ? im : "/" + im, alt: "", loading: "lazy", onerror: (e) => e.target.remove() }))) : h("div", { class: "ph none" }, mono(t.name, "habitual", null, true));
  return h("button", { class: "tile", onclick, type: "button" }, ph,
    h("div", { class: "tile-tx" }, h("div", { class: "tn" }, t.name), h("div", { class: "ts" }, `${t.items.length} alimentos` + (t.servings > 1 ? ` · ${fmt(t.servings, 1)} raciones` : "")),
      macroBadges(t.servings > 1 ? scaleN(t.nutr, 1 / t.servings) : t.nutr, t.servings > 1 ? "ración" : "plato")));
}
const foodById = (id) => S.catalog.foods.find((f) => f.id === id);

// Añadir comida: la comida y la hora arriba, el buscador (con el escáner) y pestañas; cada fila con un «+» que la añade
// con la cantidad de la última vez; al tocar la fila, su ficha con la cantidad
function addSheet(meal) {
  const ctx = { meal, time: "", tab: S.addTab || "recientes" };
  const sub = dateLabel(S.date, { weekday: "long", day: "numeric", month: "long" });
  const sh = sheet("Añadir", [], null, { sub, key: "add" });
  const mp = mealPill(ctx.meal), tp = timePill(ctx.time, true);
  const keep = () => { ctx.meal = mp.value; ctx.time = tp.value || ""; };
  mp.el.addEventListener("change", () => { keep(); drawTabs(); drawList(); }); tp.input.addEventListener("change", keep);
  const list = h("div", { class: "n-pick" });
  const search = h("input", { placeholder: "Buscar alimento o receta", autocomplete: "off", enterKeyHint: "search" });
  const sbox = h("label", { class: "n-search-s" }, icon("search"), search);
  const scan = h("button", { type: "button", class: "n-sq", title: "Escanear código de barras", "aria-label": "Escanear código de barras", onclick: () => scanBarcode(byCode) }, icon("barcode"));
  const tabs = h("div", { class: "n-tabs" });
  const foods = () => S.catalog.foods.filter((f) => !f.hidden && !f.deleted && f.reviewed);
  const noSupp = (L) => L.filter((f) => !isSupp(f));  // los suplementos tienen su bloque en Hoy: solo salen al buscarlos
  const tpls = () => S.catalog.templates.filter((t) => !t.hidden && !t.deleted && t.reviewed);
  // Lo de la última vez (o su medida por defecto): lo que añade el «+»
  const quick = (f) => {
    const l0 = (f.last_meal || {})[ctx.meal] || f.last;  // lo de la última vez en esta comida (o en cualquiera)
    const L = l0 && (f.units || []).find((u) => u.key === l0.unit_key) ? l0 : null;
    if (L) return { unit_key: L.unit_key, quantity: L.quantity };
    const du = defUnit(f);
    if (du && !["g", "ml"].includes(du.key)) return { unit_key: du.key, quantity: 1 };
    return null;  // en gramos y sin historial: mejor elegir la cantidad
  };
  const qLabel = (f, q) => { const u = (f.units || []).find((x) => x.key === q.unit_key) || {};
    return ["g", "ml"].includes(q.unit_key) ? `${fmt(q.quantity, 1)} ${q.unit_key}` : `${q.quantity !== 1 ? fmt(q.quantity, 1) + " × " : ""}${(u.label || "").replace(/^1\s+/, "")}`; };
  const addQuick = async (f, q, ev) => {
    ev.stopPropagation(); keep();
    const r = await act(() => api("POST", "/api/entries", { date: S.date, food_id: f.id, meal: ctx.meal, time: ctx.time || null, ...q }));
    if (r && r.id) toast(`${dname(f)} añadido`, { undo: () => act(() => api("DELETE", "/api/entries/" + r.id), "Quitado") });
    else toast(`${dname(f)} añadido`);
  };
  const foodRow = (f) => {
    const q = quick(f), u = q && (f.units || []).find((x) => x.key === q.unit_key);
    const [b0, l0] = foodBasis(f), n = q && u ? scaleN(u.per, q.quantity) : b0;
    const subTxt = q && u ? `${qLabel(f, q)} · ${v(n, "kcal")} kcal` : n ? `${l0.replace(/^1\s+/, "")} · ${v(n, "kcal")} kcal` : "Sin datos";
    return h("div", { class: "n-row click", onclick: () => { keep(); pickFood(f); } },
      withSeal(mono(f.name, f.category, f.image), f),
      h("div", { class: "t" }, h("b", null, h("span", { class: "nm" }, dname(f)), isEstQ(f.status) ? bEst() : offMini(f)), h("span", { class: "s" }, subTxt)),
      h("button", { type: "button", class: "n-plus", title: q ? `Añadir ${qLabel(f, q)}` : "Elegir cantidad", "aria-label": "Añadir",
        onclick: (ev) => (q ? addQuick(f, q, ev) : (ev.stopPropagation(), keep(), pickFood(f))) }, icon("plus")));
  };
  const tplRow = (t) => {
    const nS = t.servings > 1 ? t.servings : 1;
    return h("div", { class: "n-row click", onclick: () => { keep(); pickTemplate(t); } },
      mono(t.name, "comida", t.image),
      h("div", { class: "t" }, h("b", null, h("span", { class: "nm" }, t.name)), h("span", { class: "s" }, `Receta · ${t.items.length} alimentos` + (t.nutr && t.nutr.kcal != null ? ` · ${fmt(t.nutr.kcal / nS)} kcal${nS > 1 ? " la ración" : ""}` : ""))),
      h("button", { type: "button", class: "n-plus", "aria-label": "Añadir", onclick: (ev) => { ev.stopPropagation(); keep(); pickTemplate(t); } }, icon("plus")));
  };
  const TABS = [["recientes", "Recientes"], ["recetas", "Recetas"], ["favoritos", "Favoritos"], ["todos", "Todos"]];
  const drawTabs = () => tabs.replaceChildren(...TABS.map(([k, l]) => h("button", { type: "button", class: ctx.tab === k ? "on" : "", onclick: () => { ctx.tab = S.addTab = k; drawTabs(); drawList(); } }, l)));
  const byName = (a, b) => dname(a).localeCompare(dname(b), "es");
  const drawList = () => {
    const q = norm(search.value.trim()), F = foods(), T = tpls();
    tabs.classList.toggle("hidden", !!q);
    let rows;
    if (q) {
      const ws = q.split(/\s+/).filter(Boolean), has = (t) => ws.every((w) => t.includes(w));  // cada palabra, en cualquier orden
      const ft = T.filter((t) => has(norm(t.name))), ff = F.filter((f) => has(foodText(f)));
      rows = [ft.length ? h("div", { class: "n-sec" }, "Recetas") : null, ...ft.map(tplRow),
        ff.length ? h("div", { class: "n-sec" }, "Alimentos") : null, ...ff.map(foodRow),
        h("div", { class: "n-none" }, h("span", null, ff.length || ft.length ? "¿No es ninguno?" : `Sin resultados para «${search.value.trim()}»`),
          h("button", { type: "button", class: "n-lnk", onclick: () => estimateForm(search.value.trim()) }, icon("out"), "A mano"),
          h("button", { type: "button", class: "n-lnk", onclick: () => scanBarcode(byCode) }, icon("barcode"), "Escanear"))];
    } else if (ctx.tab === "recetas") {
      rows = T.sort((a, b) => (b.favorite - a.favorite) || a.name.localeCompare(b.name, "es")).map(tplRow);
      if (!rows.length) rows = [h("div", { class: "n-none" }, "Aún no hay recetas")];
    } else if (ctx.tab === "favoritos") {
      rows = [...T.filter((t) => t.favorite).map(tplRow), ...F.filter((f) => f.favorite).sort(byName).map(foodRow)];
      if (!rows.length) rows = [h("div", { class: "n-none" }, "Sin favoritos: márcalos con la estrella en su ficha")];
    } else if (ctx.tab === "todos") {
      rows = noSupp(F).sort(byName).map(foodRow);
    } else {
      // Lo de esta comida primero (alimentos sueltos y recetas juntos), por las veces que lo has tomado en ella; luego lo demás reciente
      const m = ctx.meal, um = (x) => (x.uses_meal || {})[m] || 0;
      const L = [...noSupp(F).filter((f) => f.uses_60d > 0).map((f) => [f, false]), ...T.filter((t) => t.uses_60d > 0).map((t) => [t, true])]
        .sort((a, b) => (um(b[0]) - um(a[0])) || (b[0].uses_60d - a[0].uses_60d)).slice(0, 30);
      rows = L.length ? L.map(([x, isT]) => (isT ? tplRow(x) : foodRow(x))) : noSupp(F).sort(byName).slice(0, 25).map(foodRow);
    }
    list.replaceChildren(...rows.filter(Boolean));
  };
  search.addEventListener("input", drawList);
  search.addEventListener("keydown", (e) => { if (e.key === "Enter") { const first = list.querySelector(".n-row"); if (first) first.click(); } });
  // Código de barras: si ya lo tienes, a su ficha; si no, a crear el producto con lo de Open Food Facts
  async function byCode(code) {
    try {
      const o = await api("GET", "/api/off?q=" + encodeURIComponent(code));
      const mine = (o.existing || []).map((x) => foodById(x.id)).filter((f) => f && !f.deleted);
      if (mine.length) return pickFood(mine[0]);
      if (o.missing) return toast("Ese código no está en Open Food Facts (" + o.code + ")", { error: true });
      foodEditor(null, { manual: true, off: o });
    } catch (e) { toast(e.message, { error: true }); }
  }
  const step1 = () => {
    sh.set("Añadir", [whenPills(mp, tp), h("div", { class: "n-search" }, sbox, scan), tabs, list,
      h("div", { class: "n-acts" }, h("button", { type: "button", class: "n-act", onclick: () => estimateForm("") }, icon("out"), "A mano"),
        h("button", { type: "button", class: "n-act", onclick: () => foodEditor(null) }, icon("plus"), "Nuevo producto"))], null, { sub });
    drawTabs(); drawList();
    if (matchMedia("(min-width: 641px)").matches) setTimeout(() => search.focus(), 30);
  };
  const pickFood = (f) => {
    const form = amountForm(f, { meal: ctx.meal, time: ctx.time, ...(quick(f) || {}) });  // con lo de la última vez
    const btn = primaryBtn("Añadir", submit);
    form.onTotal = (n) => { btn.textContent = n && n.kcal != null ? `Añadir · ${v(n, "kcal")} kcal` : "Añadir"; };
    form.onTotal(form.total());
    sh.set("Añadir alimento", form.el, [btn], { back: step1 });
    form.onEnter = submit;
    async function submit() {
      const d = form.value(); if (!d) return;
      Object.assign(ctx, { meal: d.meal, time: d.time || "" });
      await act(() => api("POST", "/api/entries", { date: S.date, food_id: f.id, ...d }), `${dname(f)} añadido`);
      sh.close();
    }
  };
  const pickTemplate = (t) => {
    const r = templateForm(t, { meal: t.meal && !ctx.meal ? t.meal : ctx.meal, time: ctx.time });
    const btn = primaryBtn("Añadir", async () => {
      const d = r.value(); if (!d) return;
      await act(() => api("POST", `/api/templates/${t.id}/apply`, { date: S.date, ...d }), `${t.name} añadida`);
      sh.close();
    });
    r.onTotal = (n) => { btn.textContent = n && n.kcal != null ? `Añadir · ${v(n, "kcal")} kcal` : "Añadir"; };
    r.onTotal(r.total());
    sh.set("Añadir receta", r.el, [btn], { back: step1 });
  };
  const estimateForm = (name) => {
    const f = estimateFields({ meal: ctx.meal, time: ctx.time, name });
    const btn = primaryBtn("Añadir", async () => {
      const d = f.value(); if (!d) return;
      await act(() => api("POST", "/api/entries", { date: S.date, estimate: true, ...d }), "Añadido"); sh.close();
    });
    f.onTotal = (k) => { btn.textContent = k != null ? `Añadir · ${fmt(k)} kcal` : "Añadir"; };
    sh.set("A mano", f.el, [btn], { back: step1 });
  };
  step1();
}

// Receta al apuntarla: raciones (escala todo), lo que suma y, plegados, sus alimentos (cambiar la cantidad o quitar alguno solo esta vez)
function templateForm(t, init) {
  // Cuánto te sirves, a ojo (como en los productos): lo llevan todas las entradas de la receta
  let qtyEst = false;
  const qeBtn = h("button", { type: "button", class: "n-tg", "data-tip": EYE_TIP, onclick: () => { qtyEst = !qtyEst; qeBtn.classList.toggle("on", qtyEst); } },
    h("i", { html: EYE_SVG }), h("small", null, "A ojo"));
  const nServ = t.servings > 1 ? t.servings : 1;
  const rows = t.items.map((it) => ({ it, on: true, qty: it.quantity, inp: null }));
  const food = (id) => foodById(id) || {};
  const form = { onTotal: null };
  const sumEl = h("div");
  const total = () => sumN(rows.filter((r) => r.on && r.qty > 0).map((r) => { const u = (food(r.it.food_id).units || []).find((x) => x.key === r.it.unit_key); return u ? scaleN(u.per, r.qty) : { kcal: null, protein_g: null, carbs_g: null, fat_g: null }; }));
  const draw = () => { const n = total(); sumEl.replaceChildren(kcalBig(n), macroTiles(n)); if (form.onTotal) form.onTotal(n); };
  const fq = (x) => String(Math.round(x * 10) / 10).replace(".", ",");
  // Cuánto te has comido: un número de veces la receta (1 = toda, 0,5 = la mitad, 0,25 = un cuarto) o, si tiene su peso al terminar, en gramos
  let byG = false;
  const serv = h("input", { class: "num", value: "1", inputMode: "decimal", "aria-label": "Cantidad" });
  const share = () => { const k = parseNum(serv.value); return k > 0 ? (byG ? k / t.cooked_g : k) : null; };
  const setServ = () => { const f = share(); if (f == null) return; rows.forEach((r) => { r.qty = r.it.quantity * f; r.inp.value = fq(r.qty); }); draw(); };
  serv.addEventListener("input", setServ);
  const stepServ = (d) => { const k = parseNum(serv.value) || 0;
    serv.value = fq(byG ? Math.max(10, Math.round((k + d * 10) / 10) * 10) : Math.max(0.25, Math.round((k + d * 0.25) * 4) / 4)); setServ(); };
  const unitEl = t.cooked_g > 0 ? h("label", { class: "n-unit" }, h("select", { "aria-label": "Unidad", onchange: (e) => {
      const f = share(); byG = e.target.value === "g"; serv.value = fq(f == null ? (byG ? t.cooked_g : 1) : byG ? Math.round(f * t.cooked_g) : Math.round(f * 100) / 100); setServ(); } },
      h("option", { value: "r" }, "de la receta"), h("option", { value: "g" }, `g de ${fmt(t.cooked_g)} g`)), icon("chev"))
    : h("div", { class: "n-unit static" }, h("span", null, "de la receta"));
  const meal = mealPill(init.meal), time = timePill(init.time);
  const items = rows.map((r) => {
    const f = food(r.it.food_id); const u = (f.units || []).find((x) => x.key === r.it.unit_key) || { label: r.it.unit_key, key: r.it.unit_key };
    r.inp = h("input", { class: "input num sm", value: fq(r.qty), inputMode: "decimal", oninput: (e) => { r.qty = parseNum(e.target.value); draw(); } });
    const row_ = h("label", { class: "n-row sm ing" });
    const cb = h("input", { type: "checkbox", checked: true, onchange: (e) => { r.on = e.target.checked; row_.classList.toggle("off", !r.on); draw(); } });
    const ul = ["g", "ml"].includes(u.key) ? u.key : (u.label || "").replace(/\s*\([^)]*\)\s*$/, "").replace(/^1\s+/, "");
    row_.append(cb, withSeal(mono(f.name || "?", f.category, f.image), f), h("div", { class: "t" }, h("b", null, h("span", { class: "nm" }, dname(f))), h("span", { class: "s" }, ul)), r.inp);
    return row_;
  });
  const fold = h("details", { class: "n-fold" }, h("summary", null, h("b", null, `Alimentos (${rows.length})`),
    h("span", null, rows.map((r) => dname(food(r.it.food_id))).join(", ")), icon("chev")), h("div", { class: "n-fold-b" }, items));
  form.el = h("div", null,
    nHead(mono(t.name, "habitual", t.image, true), t.name,
      ["Receta", `${t.items.length} alimentos`, t.cooked_g ? `${fmt(t.cooked_g)} g al terminar` : null].filter(Boolean).join(" · ")),
    h("div", { class: "n-amt" }, stepperEl(serv, stepServ), unitEl, qeBtn),
    sumEl, fold, whenPills(meal, time));
  form.total = total;
  form.value = () => {
    if (rows.some((r) => r.on && !(r.qty > 0))) { toast("Cantidad no válida", { error: true }); return null; }
    return { meal: meal.value, time: time.value, qty_est: qtyEst, items: rows.map((r) => ({ id: r.it.id, quantity: r.qty, skip: !r.on })) };
  };
  draw();
  return form;
}

function mealSelect(val) {
  return h("select", { class: "input" }, MEALS.map(([k, l]) => h("option", { value: k, selected: k === val }, l)));
}

function mealChips(val) {
  let cur = val || defaultMeal();
  const el = h("div", { class: "seg full" });
  const draw = () => el.replaceChildren(...MEALS.map(([k, l]) => h("button", { type: "button", class: k === cur ? "on" : "", onclick: () => { cur = k; draw(); } }, l)));
  draw();
  return { el, get value() { return cur; } };
}
function field(label, ...kids) { return h("div", { class: "field" }, h("label", { class: "f" }, label), ...kids); }
function whenRow(meal, time) {
  return h("div", { class: "when" }, field("Comida", meal.el), field("Hora", time));
}

function amountForm(food, init) {
  const du0 = defUnit(food);
  // la base «100 g» no es una medida para elegir (para eso están los gramos)
  const units = (food.units || []).filter((u, _, all) => !(/^p:/.test(u.key) && (/^\s*100\s*(g|ml)\s*$/i.test(u.label) || (u.amount === 100 && ["g", "ml"].includes(u.unit) && /^\s*100\s*(g|ml)\b/i.test(u.label))) && all.some((x) => x.key === "g" || x.key === "ml")))
    .sort((a, b) => ((du0 && b.key === du0.key) - (du0 && a.key === du0.key)) || (/^p:/.test(b.key) - /^p:/.test(a.key)));  // la de por defecto, luego las medidas, luego gramos
  let unit = init.unit_key, qty = init.quantity;
  // Por defecto: su medida («1 unidad») con 1; si no tiene, en gramos y vacío (lo escribes tú)
  if (!unit || !units.find((u) => u.key === unit)) {
    const du = defUnit(food);
    if (du) { unit = du.key; qty = ["g", "ml"].includes(du.key) ? null : 1; }
    else { const g = units.find((u) => u.key === "g" || u.key === "ml") || units[0]; unit = g ? g.key : null; qty = g && ["g", "ml"].includes(g.key) ? null : 1; }
  }
  const uLabel = (u) => ({ g: "gramos", ml: "ml", rac: "raciones", total: "receta entera", x: "ración" })[u.key] || u.label.replace(/\s*\([^)]*\)\s*$/, "").replace(/^1\s+/, "");
  const qIn = h("input", { class: "num", value: String(qty ?? "").replace(".", ","), inputMode: "decimal", "aria-label": "Cantidad" });
  const isMass = () => ["g", "ml"].includes(unit);
  const stepBy = (dir) => {
    const q = parseNum(qIn.value) || 0, st = isMass() ? (q >= 100 ? 10 : 5) : (q < 1 || (dir < 0 && q <= 1) ? 0.5 : 1);
    let n = Math.round((q + dir * st) * 100) / 100; if (n <= 0) n = st;
    qIn.value = String(n).replace(".", ","); draw();
  };
  // La medida en un desplegable (en el móvil, el selector del sistema): «Media tortilla · 300 g», «gramos»…
  // «1 lata · 330 ml»; si el nombre ya dice los gramos («100 g»), no se repiten
  const uOpt = (u) => { const l = uLabel(u), w = u.amount && ["g", "ml"].includes(u.unit) && !["g", "ml"].includes(u.key) ? `${fmt(u.amount)} ${u.unit}` : "";
    return w && !norm(l).replace(/\s/g, "").includes(norm(w).replace(/\s/g, "")) ? `${l} · ${w}` : l; };
  const uSel = h("select", { "aria-label": "Medida" }, units.map((u) => h("option", { value: u.key, selected: u.key === unit }, uOpt(u))));
  uSel.addEventListener("change", () => {
    const was = isMass(); unit = uSel.value;
    if (was && !isMass()) qIn.value = "1";
    if (!was && isMass()) { qIn.value = ""; setTimeout(() => qIn.focus(), 30); }
    draw();
  });
  const unitsEl = h("label", { class: "n-unit" + (units.length < 2 ? " one" : "") }, uSel, units.length > 1 ? icon("chev") : null);
  const meal = mealPill(init.meal), time = timePill(init.time);
  const sumEl = h("div"), note = h("div", { class: "note warn hidden" });
  let qtyEst = !!init.qty_est;
  const qeBtn = h("button", { type: "button", class: "n-tg" + (qtyEst ? " on" : ""), "data-tip": EYE_TIP, onclick: () => { qtyEst = !qtyEst; qeBtn.classList.toggle("on", qtyEst); } },
    h("i", { html: EYE_SVG }), h("small", null, "A ojo"));
  const form = { onEnter: null, onTotal: null };
  const cur = () => { const u = units.find((x) => x.key === unit), q = parseNum(qIn.value); return u && q > 0 ? scaleN(u.per, q) : { kcal: null, protein_g: null, carbs_g: null, fat_g: null, missing: [] }; };
  const draw = () => {
    const u = units.find((x) => x.key === unit), q = parseNum(qIn.value), n = cur();
    qeBtn.classList.toggle("hidden", !isMass() && !init.qty_est);  // «a ojo» al escribir los gramos (o si ya estaba marcado, para poder quitarlo)
    const w = u && u.amount && ["g", "ml"].includes(u.unit) && q > 0 && !isMass() ? h("span", { class: "n-rng" }, `${fmt(u.amount * q)} ${u.unit}`) : null;
    sumEl.replaceChildren(kcalBig(n, w), macroTiles(n));
    const miss = u ? (u.per.missing || []) : [];
    note.classList.toggle("hidden", !miss.length && !!u);
    note.textContent = !u ? "Este alimento no tiene unidades registrables." : miss.length === 4 ? "Sin datos nutricionales: se apunta como pendiente (no cuenta como 0)" : "Faltan macros: no se suman como 0";
    if (form.onTotal) form.onTotal(n);
  };
  qIn.addEventListener("input", draw);
  qIn.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && form.onEnter) form.onEnter();
    if (e.key === "ArrowUp") { e.preventDefault(); stepBy(1); }
    if (e.key === "ArrowDown") { e.preventDefault(); stepBy(-1); }
  });
  const [b0, l0] = foodBasis(food);
  const sub = [food.brand ? brandShortOf(food) : null, b0 ? `${l0}: ${v(b0, "kcal")} kcal` : null].filter(Boolean).join(" · ");
  const badge = isEstQ(food.status) && !isSupp(food) ? bEst(true) : isLbl(food) ? srcPill(food) : null;
  const ph = food.image === PH_LOADING ? h("div", { class: "mono lg" }, phLoading(true)) : withSeal(mono(food.name, food.kind === "receta" ? "receta" : food.category, food.image, true), food);
  form.el = h("div", null, nHead(ph, dname(food), sub, badge),
    h("div", { class: "n-amt" }, stepperEl(qIn, stepBy), unitsEl, qeBtn),
    sumEl, note, whenPills(meal, time));
  form.total = cur;
  form.value = () => {
    const q = parseNum(qIn.value);
    if (!(q > 0)) { toast(qIn.value.trim() ? "Cantidad no válida" : "Pon la cantidad", { error: true }); qIn.focus(); return null; }
    return { quantity: q, unit_key: unit, meal: meal.value, time: time.value, qty_est: (isMass() || init.qty_est) && qtyEst };
  };
  draw();
  setTimeout(() => { if (matchMedia("(min-width: 641px)").matches || !qIn.value) { qIn.focus(); qIn.select(); } }, 60);
  return form;
}
const brandShortOf = (f) => f.brand_label || f.brand || null;

// Comida fuera (un plato o una bebida estimados): qué es, cuánto, kcal y macros; el rango y los detalles, plegados
function estimateFields(init) {
  // Comida fuera: qué es, cuánto (gramos a ojo, raciones o unidades) y los valores estimados por 100 g (o por ración/unidad);
  // el total sale solo. Al editar una ya apuntada, sus valores son los de «1 ración».
  const name = h("input", { class: "input", placeholder: "Ej.: ensaladilla rusa", value: init.name || "" });
  const m0 = /^~?\s*(\d+(?:[.,]\d+)?)\s*(g|ml)$/.exec((init.unit_label || "").trim());
  let unit = m0 ? m0[2] : init.kcal != null ? "r" : "g";
  const isM = () => unit === "g" || unit === "ml";  // por peso o volumen: valores por 100
  const q = h("input", { class: "num", inputMode: "decimal", value: m0 ? m0[1] : init.kcal != null ? "1" : "", placeholder: isM() ? unit : "1", "aria-label": "Cantidad" });
  const base = m0 ? 100 / parseNum(m0[1]) : 1;  // valores guardados (totales) → por 100 g o por 1
  const num = (k, ph) => h("input", { class: "input num", inputMode: "decimal", placeholder: ph || "?", value: init[k] == null ? "" : String(Math.round(init[k] * base * 10) / 10).replace(".", ",") });
  const kc = num("kcal"), p = num("protein_g", "g"), c = num("carbs_g", "g"), g = num("fat_g", "g"), mn = num("kcal_min", "kcal"), mx = num("kcal_max", "kcal");
  if (m0) { mn.value = init.kcal_min == null ? "" : String(init.kcal_min).replace(".", ","); mx.value = init.kcal_max == null ? "" : String(init.kcal_max).replace(".", ","); }
  const nota = h("input", { class: "input", placeholder: "Ingredientes, sitio, aceite…", value: init.note || "" });
  const meal = mealPill(init.meal), time = timePill(init.time);
  const sel = h("select", { "aria-label": "Unidad", onchange: (e) => { unit = e.target.value; per.textContent = isM() ? `Valores por 100 ${unit}` : unit === "r" ? "Valores por ración" : "Valores por unidad"; q.placeholder = isM() ? unit : "1"; qeBtn.classList.toggle("hidden", !isM()); draw(); } },
    h("option", { value: "g", selected: unit === "g" }, "gramos"), h("option", { value: "ml", selected: unit === "ml" }, "ml"), h("option", { value: "r", selected: unit === "r" }, "raciones"), h("option", { value: "u" }, "unidades"));
  const per = h("b", null, isM() ? `Valores por 100 ${unit}` : "Valores por ración");
  // Gramos a ojo o pesados (como en los productos): a ojo se apunta «~150 g»
  let qe = m0 ? /^~/.test(init.unit_label.trim()) : true;
  const qeBtn = h("button", { type: "button", class: "n-tg" + (qe ? " on" : "") + (isM() ? "" : " hidden"), "data-tip": EYE_TIP, onclick: () => { qe = !qe; qeBtn.classList.toggle("on", qe); } },
    h("i", { html: EYE_SVG }), h("small", null, "A ojo"));
  const factor = () => { const x = parseNum(q.value); return x > 0 ? (isM() ? x / 100 : x) : null; };
  const tot = () => { const f_ = factor(); const t = (el) => { const x = parseNum(el.value); return f_ == null || !(x >= 0) || el.value === "" ? null : Math.round(x * f_ * 10) / 10; };
    return { kcal: t(kc), protein_g: t(p), carbs_g: t(c), fat_g: t(g) }; };
  const sumEl = h("div");
  const f = { onTotal: null };
  const draw = () => { const n = tot(); sumEl.replaceChildren(kcalBig(n)); f.onTotal && f.onTotal(n.kcal); };
  [q, kc, p, c, g].forEach((el) => el.addEventListener("input", draw));
  const stepQ = (d) => { const x = parseNum(q.value) || 0; q.value = fmt(Math.max(isM() ? 10 : 0.5, x + d * (isM() ? 25 : x < 1 || (d < 0 && x <= 1) ? 0.5 : 1)), 1); draw(); };
  // Origen de los valores, como en los productos: etiqueta (o web del fabricante) = exactos, sin rango; estimación = con rango opcional
  let exact = init.quality === "etiqueta";
  const srcSeg = h("div", { class: "seg full src-seg" });
  const drawSrc = () => { srcSeg.replaceChildren(...[["etiqueta", "Etiqueta", exact], ["estimacion", "Estimación", !exact]].map(([k, l, on]) =>
    h("button", { type: "button", class: on ? "on" : "", onclick: () => { exact = k === "etiqueta"; drawSrc(); rngBox.classList.toggle("hidden", exact); } }, l))); };
  // Bebidas con alcohol: los gramos de alcohol puro del total (los pone el agente; aquí se pueden poner o corregir)
  const alcG = h("input", { class: "input num", inputMode: "decimal", placeholder: "—", value: init.alcohol_g == null ? "" : String(init.alcohol_g).replace(".", ",") });
  const open = init.kcal_min != null || init.kcal_max != null || !!init.note || init.alcohol_g != null;
  const rngBox = h("div", { class: "n-grid2" + (exact ? " hidden" : "") }, field("Mínimo (kcal del total)", mn), field("Máximo", mx));
  drawSrc();
  const more = h("div", { class: "n-morebox" + (open ? "" : " hidden") }, rngBox,
    h("div", { class: "gap-top" }, field("Alcohol (g del total)", alcG), h("div", { class: "faint sm alc-hint" }, "Solo en bebidas: una caña ≈ 8 g, una copa de vino ≈ 12 g, un cubata ≈ 16–22 g. Si lo dejas vacío, se calcula de lo que pongas (cerveza, 4,5 %, 250 ml…).")),
    h("div", { class: "gap-top" }, field("Detalles", nota)));
  const moreBtn = h("button", { type: "button", class: "n-more" + (open ? " hidden" : ""), onclick: () => { more.classList.remove("hidden"); moreBtn.classList.add("hidden"); (exact ? nota : mn).focus(); } }, icon("plus"), "Margen y detalles");
  f.el = h("div", { class: "n-est" },
    field("Qué es", name),
    h("div", { class: "n-amt" }, stepperEl(q, stepQ), h("label", { class: "n-unit" }, sel, icon("chev")), qeBtn),
    sumEl,
    h("div", { class: "n-per" }, per),
    h("div", { class: "n-grid4" }, field("kcal", kc), field("Proteína", p), field("Carbos", c), field("Grasas", g)),
    h("div", { class: "gap-top src-field" }, field("Origen de los valores", srcSeg)),
    moreBtn, more, whenPills(meal, time));
  draw();
  setTimeout(() => (init.name ? kc : name).focus(), 60);
  f.value = () => {
    const n = tot(), x = parseNum(q.value);
    if (!name.value.trim()) { toast("Pon qué es", { error: true }); name.focus(); return null; }
    if (!(x > 0)) { toast("Pon cuánto", { error: true }); q.focus(); return null; }
    const vals = { ...n, kcal_min: exact ? null : parseNum(mn.value), kcal_max: exact ? null : parseNum(mx.value), exacto: exact };
    if ([kc, p, c, g, mn, mx].some((el) => el.value !== "" && Number.isNaN(parseNum(el.value)))) { toast("Hay un número no válido", { error: true }); return null; }
    const lbl = isM() ? `${qe ? "~" : ""}${fmt(x)} ${unit}` : unit === "r" ? (x === 1 ? "1 ración" : x === 0.5 ? "media ración" : `${fmt(x, 1)} raciones`) : (x === 1 ? "1 unidad" : `${fmt(x, 1)} unidades`);
    return { name: name.value.trim(), unit_label: lbl, ...vals, note: nota.value.trim() || null, meal: meal.value, time: time.value, alcohol_g: parseNum(alcG.value) || null };
  };
  return f;
}

// Ficha de una comida apuntada para leer (día cerrado, o una comida fuera): foto, kcal, macros y los datos; «Editar» si se puede
function entryView(e, footer) {
  const fo = foodById(e.food_id) || {}, est = e.kind === "estimacion";
  const qty = est && e.unit_label === "ración estimada" ? null : e.unit_label;
  const range = est && e.kcal_min != null && e.kcal_max != null && e.kcal_max > e.kcal_min;
  const pos = range && e.kcal != null ? Math.max(0, Math.min(100, (100 * (e.kcal - e.kcal_min)) / (e.kcal_max - e.kcal_min))) : null;
  const row = (l, val) => val == null || val === "" ? null : h("div", { class: "n-kv" }, h("span", null, l), h("b", null, val));
  const badge = isEstQ(e.quality) ? bEst(true) : isLbl(fo) ? srcPill(fo) : null;
  const ph = entryPhoto(e, fo, true);
  if (est) { ph.classList.add("pick"); ph.title = e.image ? "Cambiar la foto" : "Poner una foto"; ph.onclick = () => entryPhotoSheet(e);
    if (!e.image) ph.append(h("i", { class: "ph-add" }, icon("camera"))); }
  return [
    nHead(ph, fo.id && e.kind !== "estimacion" ? dname(fo) : e.name,
      [qty, (MEALS.find((m) => m[0] === e.meal) || [0, e.meal])[1] + (e.time ? ", " + e.time : "")].filter(Boolean).join(" · "), badge),
    kcalBig(e, range ? h("span", { class: "n-rng" }, `entre ${fmt(e.kcal_min)} y ${fmt(e.kcal_max)}`) : null),
    range ? h("div", { class: "n-range" }, h("u", { style: { left: `calc(${pos}% - 1.5px)` } })) : null,
    macroTiles(e),
    e.note ? h("div", { class: "n-det" }, e.note) : null,
    !est ? h("div", { class: "n-kvs" }, row("Cantidad", qty), e.qty_est ? row("Cantidad a ojo", "Sí") : null,
      row("Valores", isEstQ(e.quality) ? "Estimados" : e.quality === "etiqueta" ? "De la etiqueta" : QUAL[e.quality] || e.quality)) : null,
    footer || null];
}
// Desde un apunte, al producto en Comida (para verlo o editarlo): se abre encima y al cerrarlo vuelves al apunte
function foodLink(e) {
  const fo0 = e.food_id ? foodById(e.food_id) : null;
  if (!fo0 || !fo0.id || fo0.deleted) return null;
  // El producto se busca al tocar (no el de cuando se abrió la ficha): si lo acabas de editar, sale ya cambiado
  return h("button", { class: "btn ghost sm food-lnk", title: "Abrir el producto en Comida", onclick: () => { const fo = foodById(e.food_id) || fo0;
    return fo.kind === "receta" ? recipeEditor(fo) : foodEditor(fo, { onSaved: () => reopenEntry(e) }); } },
    icon("out"), fo0.kind === "receta" ? "Ver receta" : "Ver producto");
}
// Foto de algo apuntado a mano (el plato del bar, la bebida): galería o cámara; se ve en Hoy y en su ficha
function entryPhotoSheet(e) {
  const fin = h("input", { type: "file", accept: "image/*", class: "hidden" });
  const save = async (url) => { const done = progress("Subiendo foto");
    try { const r = await api("POST", `/api/entries/${e.id}/image`, { data_url: url }); e.image = r.image; await refresh(); reopenEntry(e); }
    catch (er) { toast(er.message || "No se pudo guardar la foto", { error: true }); } finally { done(); } };
  fin.addEventListener("change", async () => { const file = fin.files[0]; fin.remove(); if (!file) return;
    try { await save(await resizeImage(file, 800)); } catch (er) { toast(er.message || "Imagen no válida", { error: true }); } });
  document.body.append(fin);
  photoSheet(e.name, null, e.image, () => fin.click(), () => cameraSheet(save),
    e.image ? async () => { await act(() => api("POST", `/api/entries/${e.id}/image`, { data_url: null }), "Foto quitada"); e.image = null; reopenEntry(e); } : null);
}
// Vuelve a abrir la ficha de una entrada con sus datos al día (después de cambiar su foto o su producto)
function reopenEntry(e) {
  const ne = S.day && S.day.date === e.date ? Object.values(S.day.meals).flatMap((m) => m.entries).find((x) => x.id === e.id) : null;
  const x = ne || e;
  if (S.day && S.day.status === "cerrado" && x.kind !== "estimacion") entryInfo(x); else entrySheet(x);
}
// Lo apuntado a mano → producto de tu biblioteca (con sus valores, foto y alcohol); lo apuntado queda unido a él
async function entryToFood(e, sh) {
  const r = await act(() => api("POST", `/api/entries/${e.id}/producto`, {}), "Producto creado: ya lo puedes buscar y añadir");
  if (!r) return;
  if (sh) sh.close();
  const fo = foodById(r.food.id);
  if (fo) foodEditor(fo);
}
function entryInfo(e) {
  sheet("Comida", [...entryView(e), h("div", { class: "note" }, icon("lock"), " Día cerrado: para cambiar algo, reábrelo.")],
    null, { sub: dateLabel(e.date, { weekday: "long", day: "numeric", month: "long" }), key: "entry", titleExtra: foodLink(e) });
}
const chipsOf = (n) => h("div", { class: "mchips num" }, h("i", { class: "p" }, v(n, "protein_g")), h("i", { class: "c" }, v(n, "carbs_g")), h("i", { class: "g" }, v(n, "fat_g")));
function entrySheet(e) {
  const del = async () => {
    await act(() => api("DELETE", "/api/entries/" + e.id));
    sh.close();
    toast(`${e.name} eliminado`, { undo: () => act(() => api("POST", `/api/entries/${e.id}/restore`), "Restaurado") });
  };
  let sh;
  if (e.kind === "estimacion") {
    // Primero la ficha (como se lee); «Editar» la convierte en el formulario
    const edit = () => {
      const f = estimateFields({ ...e });
      let ab = null;
      const btn = primaryBtn("Guardar", async () => { if (ab && !ab.changed()) return view(); const d = f.value(); if (!d) return; await act(() => api("PUT", "/api/entries/" + e.id, d), "Guardado"); sh.close(); });
      ab = acceptBtn(btn, f.el, () => f.value(), () => "Guardar");
      sh.set("Editar", f.el, [h("button", { class: "btn ghost danger", onclick: del }, "Eliminar"), h("span", { class: "grow" }), btn], { back: view });
    };
    const view = () => sh.set("A mano", entryView(e), [h("button", { class: "btn ghost danger", onclick: del }, "Eliminar"), h("span", { class: "grow" }),
      h("button", { class: "btn lg", onclick: edit }, icon("edit"), "Editar")], { back: null,
      titleExtra: h("button", { class: "btn ghost sm food-lnk", title: "Guardarlo en tu biblioteca para añadirlo otras veces", onclick: () => entryToFood(e, sh) }, icon("plus"), "Convertir en producto") });
    sh = sheet("A mano", [], null, { key: "entry" });
    view();
    return;
  }
  const food = foodById(e.food_id);
  if (!food) { toast("Alimento no disponible", { error: true }); return; }
  const form = amountForm(food, { unit_key: e.unit_key, quantity: e.quantity, meal: e.meal, time: e.time, qty_est: e.qty_est, editing: true });
  let ab = null, lastN = null;
  const save = async () => { if (ab && !ab.changed()) return sh.close(); const d = form.value(); if (!d) return; await act(() => api("PUT", "/api/entries/" + e.id, d), "Guardado"); sh.close(); };
  const btn = primaryBtn("Guardar", save);
  const saveLbl = () => lastN && lastN.kcal != null ? `Guardar · ${v(lastN, "kcal")} kcal` : "Guardar";
  form.onTotal = (n) => { lastN = n; if (ab) ab.upd(); else btn.textContent = saveLbl(); };
  form.onTotal(form.total());
  form.onEnter = save;
  ab = acceptBtn(btn, form.el, () => form.value(), saveLbl);  // sin cambios: «Aceptar» (cierra)
  sh = sheet("Editar", form.el, [h("button", { class: "btn ghost danger", onclick: del }, "Eliminar"), h("span", { class: "grow" }), btn], { key: "entry", titleExtra: foodLink(e) });
  // Las notas de antes no se editan, pero se ven
  if (e.note) form.el.append(h("div", { class: "n-det after" }, e.note));
}

// ------------------------------------------------------------- actividad
function activitySheet(st) {
  const closed = st.status === "cerrado";
  const sh = sheet("Actividad", []);
  const draw = (editing) => {
    const acts = (S.day && S.day.date === st.date ? S.day.activities : st.activities);
    const list = acts.map((a) => h("div", { class: "item", onclick: closed ? null : () => draw(a) },
      h("div", { class: "nm" }, (ACT_TYPES.find((x) => x[0] === a.type) || [0, a.type])[1], a.description ? h("span", { class: "muted", style: { fontWeight: 400 } }, " · " + a.description) : null),
      h("div", { class: "kc num" }, fmt(((S.day.energy.exercise || []).find((x) => x.id === a.id) || {}).kcal), " kcal"),
      h("div", { class: "sub" }, [a.minutes ? fmt(a.minutes) + " min" : null, a.intensity, a.kcal_source === "manual" ? "kcal netas manuales" : "estimado", a.steps_in_activity ? fmt(a.steps_in_activity) + " pasos en sesión" : null].filter(Boolean).join(" · ")), h("div")));
    if (closed) { sh.set("Actividad", acts.length ? h("div", { class: "list" }, list) : h("div", { class: "muted" }, st.day.rest_day === 1 ? "Día de descanso" : "Sin actividad"), null); return; }
    const a = editing || { type: "fuerza", intensity: "normal" };
    let type = a.type, inten = a.intensity || "normal";
    const typeChips = h("div", { class: "chips" });
    const intSeg = h("div", { class: "seg" });
    const minIn = h("input", { class: "input num", inputMode: "numeric", value: a.minutes ?? "", placeholder: "min" });
    const kcIn = h("input", { class: "input num", inputMode: "numeric", value: a.kcal_source === "manual" ? a.kcal_net : "", placeholder: "auto" });
    const stIn = h("input", { class: "input num", inputMode: "numeric", value: a.steps_in_activity ?? "", placeholder: "—" });
    const desc = h("input", { class: "input", value: a.description || "", placeholder: "Ej.: pecho en Teatinos" });
    const stepsBox = h("div", null, h("label", { class: "f" }, "Pasos de la sesión ya incluidos en el contador"), stIn);
    const redraw = () => {
      typeChips.replaceChildren(...ACT_TYPES.map(([k, l]) => h("button", { class: "chip" + (k === type ? " on" : ""), onclick: () => { type = k; redraw(); } }, l)));
      intSeg.replaceChildren(...INTENS.map((k) => h("button", { class: k === inten ? "on" : "", onclick: () => { inten = k; redraw(); } }, k)));
      stepsBox.classList.toggle("hidden", !STEP_TYPES.includes(type));
    };
    redraw();
    const save = async () => {
      const body = { date: st.date, type, intensity: inten, minutes: parseNum(minIn.value), kcal_net: parseNum(kcIn.value), steps_in_activity: parseNum(stIn.value), description: desc.value || null };
      if ([body.minutes, body.kcal_net, body.steps_in_activity].some(Number.isNaN)) return toast("Número no válido", { error: true });
      if (editing) await act(() => api("PUT", "/api/activities/" + editing.id, body), "Actividad guardada");
      else await act(() => api("POST", "/api/activities", body), "Actividad añadida");
      draw();
    };
    const rest = st.day.rest_day === 1;
    sh.set(editing ? "Editar actividad" : "Actividad", [
      acts.length && !editing ? [h("div", { class: "list", style: { marginBottom: "16px" } }, list)] : null,
      h("div", { class: "sec-t" }, editing ? "Editar" : "Añadir sesión"),
      typeChips,
      h("div", { class: "grid2", style: { marginTop: "12px" } }, h("div", null, h("label", { class: "f" }, "Duración (min)"), minIn), h("div", null, h("label", { class: "f" }, "kcal netas (si las sabes)"), kcIn)),
      h("div", { style: { marginTop: "12px" } }, h("label", { class: "f" }, "Intensidad"), intSeg),
      h("div", { class: "grid2", style: { marginTop: "12px" } }, h("div", null, h("label", { class: "f" }, "Descripción"), desc), stepsBox),
      h("div", { class: "note" }, "Sin kcal manuales se estima el gasto NETO (MET − 1) para no duplicar el metabolismo basal."),
    ], [
      editing ? h("button", { class: "btn ghost danger", onclick: async () => { await act(() => api("DELETE", "/api/activities/" + editing.id), "Actividad eliminada"); draw(); } }, "Eliminar")
        : (!acts.length ? h("button", { class: "btn ghost", onclick: async () => { await act(() => api("PUT", "/api/days/" + st.date, { rest_day: !rest }), rest ? "Descanso desmarcado" : "Marcado como descanso"); sh.close(); } }, rest ? "Quitar descanso" : "Día de descanso") : null),
      h("span", { class: "grow" }),
      editing ? h("button", { class: "btn ghost", onclick: () => draw() }, "Cancelar") : null,
      h("button", { class: "btn primary", onclick: save }, editing ? "Guardar" : "Añadir")]);
  };
  draw();
}

// ----------------------------------------------------------------- cierre
function summaryView(s, extra) {
  const t = s.intake, tg = s.target || {}, en = s.energy, d = s.diffs || {};
  // fila principal (negrita) y filas de desglose (sangradas, más pequeñas)
  const main = (a, b, c) => h("tr", { class: "main" }, h("td", null, a), h("td", { class: "r num" }, b), h("td", { class: "r num faint" }, c || ""));
  const sub = (a, b, c) => h("tr", { class: "sub" }, h("td", null, a), h("td", { class: "r num" }, b), h("td", { class: "r num faint" }, c || ""));
  // objetivo y, al lado, la diferencia en un badge neutro
  const og = (goal, diff, ok, dec = 0) => goal == null ? "" : h("span", { class: "og" }, fmt(goal, dec),
    h("span", { class: "ogd " + (ok ? "ok" : "off") }, Math.abs(diff) < 0.5 ? "=" : signed(Math.round(diff))));
  const gap = () => h("tr", { class: "gap" }, h("td", { colspan: 3 }));
  const bal = s.balance;
  return h("div", null,
    h("table", { class: "t sumtbl v2" },
      h("tr", null, h("th", null, ""), h("th", { class: "r" }, "Día"), h("th", { class: "r" }, "Objetivo")),
      main("Calorías", v(t, "kcal") + " kcal", tg.kcal ? og(tg.kcal, d.kcal, Math.abs(d.kcal) <= 0.05 * tg.kcal) : ""),
      sub("Proteína", v(t, "protein_g") + " g", tg.protein_g != null ? og(tg.protein_g, d.protein_g, d.protein_g >= -5) : ""),
      sub("Carbohidratos", v(t, "carbs_g") + " g", tg.carbs_g != null ? og(tg.carbs_g, d.carbs_g, Math.abs(d.carbs_g) <= 0.15 * tg.carbs_g) : ""),
      sub("Grasas", v(t, "fat_g") + " g", tg.fat_mid_g != null ? og(tg.fat_mid_g, (t.fat_g || 0) - tg.fat_mid_g, (t.fat_g || 0) >= (tg.fat_min_g || 0) && (t.fat_g || 0) <= (tg.fat_max_g || 1e9)) : ""),
      gap(),
      main("Gasto estimado", fmt(en.total) + " kcal" + (en.complete ? "" : " *"), en.complete ? "" : "incompleto"),
      sub("Metabolismo basal", fmt(en.bmr), ""), sub("Digestión", fmt(en.tef), ""), sub("Día a día", fmt(en.neat), ""),
      sub("Pasos", en.steps_kcal == null ? "?" : fmt(en.steps_kcal), ""), sub("Entrenos", fmt(en.exercise_kcal), ""),
      gap(),
      (() => { // el balance frente al que buscabas: según el gasto, la diferencia elegida; fijo, objetivo − gasto
        const objB = tg.dynamic ? tg.kcal_offset : tg.kcal && en.total != null ? tg.kcal - en.total : null;
        return h("tr", { class: "main bal " + (bal == null ? "" : bal < 0 ? "neg" : "pos") }, h("td", null, "Balance estimado"), h("td", { class: "r num" }, signed(bal) + " kcal"),
          h("td", { class: "r num faint" }, bal == null ? "" : objB != null ? h("span", { class: "og" }, signed(Math.round(objB))) : bal < 0 ? "déficit" : "superávit"));
      })(),
      gap(),
      main("Peso", s.weight_kg != null ? kgf(s.weight_kg) + " kg" : "—", ""),
      main("Pasos", s.steps != null ? fmt(s.steps) : "—", ""),
      h("tr", { class: "main" }, h("td", null, "Entreno"), h("td", { class: "r wrapv" }, s.activities.length ? s.activities.map((a) => `${a.description || (ACT_TYPES.find((x) => x[0] === a.type) || [0, a.type])[1]}${a.minutes ? " · " + fmt(a.minutes) + " min" : ""}`).join(", ") : "descanso"), h("td", null))),
    (t.missing || []).length ? h("div", { class: "note warn" }, "* Totales mínimos: hay valores desconocidos.") : null,
    s.observations && s.observations.length ? h("ul", { class: "obs" }, s.observations.map((o) => h("li", null, o))) : null,
    extra || null);
}

// Cómo fue el día sin contar los pasos (de pie, tareas…): cambia el «día a día» del gasto
function neatPicker(date, onDone) {
  // Día a día (lo que te mueves aparte de pasos y entrenos): con reloj, una sugerencia (que puedes cambiar); si no, se elige.
  // Una sola fila con un desplegable; «¿De dónde sale?» explica la sugerencia con sus números.
  const st = S.day && S.day.date === date ? S.day : null;
  const levels = (st && st.neat_levels) || [];
  const cur = st ? st.day.neat_kcal : null, hint = st && st.neat_hint;
  const short = { cama: "En cama o enfermo", casa: "Sentado casi todo", ligero: "Algo de movimiento", normal: "Normal", activo: "Activo", muy: "Muy activo" };
  const isHint = hint && (cur == null || Math.abs(cur - hint.kcal) < 1);
  const sel = h("select", { "aria-label": "Día a día", onchange: async (e) => { if (e.target.value === "") return; await act(() => api("PUT", "/api/days/" + date, { neat_kcal: +e.target.value })); onDone && onDone(); } },
    hint || cur != null ? null : h("option", { value: "", selected: true }, "Elige…"),
    hint ? h("option", { value: hint.kcal, selected: isHint }, `Sugerido · ${fmt(hint.kcal)} kcal`) : null,
    levels.map((l) => { const k = l.kcal_adj ?? l.kcal; return h("option", { value: k, selected: !isHint && cur != null && (Math.abs(cur - k) < 1 || Math.abs(cur - l.kcal) < 1) }, `${short[l.key] || l.label} · ${fmt(k)} kcal`); }));
  const conf = hint ? { alta: "fiable", media: "orientativa", baja: "poco fiable" }[hint.confianza] || "" : "";
  return h("div", { class: "neat2 wrap" + (!hint && cur == null ? " req" : "") },
    h("span", { class: "neat2-l" }, "Día a día"),
    h("label", { class: "n-pill sel neat2-s" }, sel, icon("chev")),
    hint ? h("button", { type: "button", class: "neat2-why", onclick: () => neatWhySheet(hint) }, h("span", null, `Sugerencia con el reloj: ${(short[hint.nivel] || hint.nombre).toLowerCase()}, ${conf}.`), h("b", null, "¿De dónde sale?"), icon("right"))
      : h("small", { class: "neat2-why faint" }, "Lo que te mueves sin contar pasos ni entrenos (de pie, tareas…)"));
}
// De dónde sale la sugerencia del día a día: el reloj frente a tus días normales (no su número tal cual)
function neatWhySheet(x) {
  const r = (l, v, s_) => h("div", { class: "nw-r" }, h("span", null, l), h("b", { class: "num" }, v), s_ ? h("small", null, s_) : null);
  const FU = { registros: "registros de la app del reloj", agregado: "total del día de Health Connect" };
  const rel = x.metodo === "relativo";
  sheet("Día a día sugerido", [
    h("div", { class: "cy-top" }, h("div", { class: "grow" }, h("b", { class: "cy-big" }, `${fmt(x.kcal)} kcal`), h("span", { class: "faint" }, `${x.nombre} · confianza ${x.confianza}`))),
    h("div", { class: "sec-t" }, "Cómo se calcula"),
    h("div", { class: "nw-kvs" },
      r("Tu día a día habitual", `${fmt(x.base)} kcal`, "lo que eliges en tus días cerrados"),
      r("Reloj hoy, sin entrenos", `${fmt(x.reloj_activas)} kcal`, FU[x.fuente] || x.fuente),
      rel ? r("Lo normal para tus pasos", `${fmt(x.esperado_reloj)} kcal`, `según ${x.dias} días tuyos sin entreno`) : null,
      rel ? r("Se sale de lo normal", `${x.residuo_reloj > 0 ? "+" : ""}${fmt(x.residuo_reloj)} kcal del reloj`, x.raro ? "dato raro: casi no cuenta" : null) : null,
      rel ? r("En nuestras kcal", `${x.ajuste > 0 ? "+" : ""}${fmt(x.ajuste)} kcal`, `cuenta un ${fmt(x.peso * 100)} %`) : r("Reloj menos tus pasos", `${fmt(x.resto_bruto)} kcal`, "a medias con lo habitual"),
      r("Sugerido", `${fmt(x.kcal)} kcal`, x.nombre)),
    h("div", { class: "note" }, rel
      ? "Las kcal de un reloj fallan mucho en número (un 30 % o más, y cada marca a su manera), pero suben y bajan con lo que te mueves. Por eso no se usan tal cual: se mira cuánto se sale hoy tu reloj de lo que suele dar por tus pasos, y eso mueve tu día a día habitual arriba o abajo."
      : `Aún no hay bastantes días sin entreno con el reloj para compararte contigo (hacen falta unos 8; hay ${x.dias}). Mientras, la sugerencia va a medias entre lo habitual y lo que queda del reloj al quitar tus pasos.`),
    Object.keys(x.fuentes || {}).length > 1 ? h("div", { class: "note" }, "Fuentes de hoy: " + Object.entries(x.fuentes).map(([k, v_]) => `${FU[k] || k} ${fmt(v_)} kcal`).join(" · ") + `. Se usa la que mejor sigue a tus pasos.`) : null,
    h("div", { class: "note" }, "El nivel de verdad lo ajusta la calibración con tu peso. Si sabes que fue distinto (enfermo, mudanza, boda…), elige otro en el desplegable: manda lo que elijas."),
  ].filter(Boolean), null, { center: true, key: "neatwhy" });
}
async function closeSheet(date) {
  const sh = sheet("Cerrar día", h("div", { class: "muted" }, "Comprobando…"));
  const draw = async () => {
    let chk;
    try { chk = await api("GET", `/api/days/${date}/close-check`); } catch (e) { toast(e.message, { error: true }); return; }
    const fixes = { peso: ["weight_kg", "kg"], pasos: ["steps", "pasos"] };
    const warns = h("ul", { class: "warns" }, chk.warnings.map((w) => {
      const li = h("li", { class: w.level }, h("i", { class: "wdot" }), h("span", { class: "wt" }, w.text));
      if (fixes[w.code]) {
        const [field, ph] = fixes[w.code];
        const inp = h("input", { class: "input num", placeholder: ph, inputMode: "decimal" });
        const go = async () => { const n = parseNum(inp.value); if (n == null || n < 0 || (field === "weight_kg" && !(n > 0))) return; await act(() => api("PUT", "/api/days/" + date, { [field]: n })); draw(); };
        inp.addEventListener("keydown", (e) => { if (e.key === "Enter") go(); });
        li.append(h("span", { class: "fix" }, inp, h("button", { class: "btn sm", onclick: go }, "Guardar")));
      } else if (w.code === "suplementos") {
        li.append(h("span", { class: "fix" }, (w.supplements || []).map((x) => h("button", { class: "btn sm", onclick: async () => {
          await act(() => api("POST", "/api/entries", { date, food_id: x.id, unit_key: x.portion_id ? "p:" + x.portion_id : "g", quantity: x.portion_id ? 1 : 5, meal: "otro" }), x.name + " apuntado"); draw(); } }, "Sí"))));
      } else if (w.code === "entreno" && w.id) {
        li.append(detActions(w.id, S.day && S.day.date === date ? S.day.workouts : [], () => { refresh(); draw(); }));
      } else if (w.code === "actividad") {
        li.append(h("span", { class: "fix" }, h("button", { class: "btn sm", onclick: async () => { await act(() => api("PUT", "/api/days/" + date, { rest_day: true })); draw(); } }, "Fue descanso"),
          h("button", { class: "btn sm", onclick: () => { activitySheet(S.day); } }, "Añadir")));
      }
      return li;
    }));
    const doClose = async (force) => {
      try {
        const r = await api("POST", `/api/days/${date}/close`, { force });
        if (!r.closed) { toast("Faltan datos importantes", { error: true }); return; }
        sh.close(); await refresh(); toast("Día cerrado");
      } catch (e) { toast(e.message, { error: true }); }
    };
    sh.set("Cerrar " + (date === todayISO() ? "hoy" : dateLabel(date)), [
      neatPicker(date, () => draw()),
      chk.warnings.length ? [h("div", { class: "sec-t" }, chk.has_important ? "Falta por registrar" : "Avisos"), warns] : h("div", { class: "ok-box" }, "Todo registrado."),
      h("div", { class: "sec-t" }, "Resumen"), summaryView(chk.summary)],
      [h("button", { class: "btn", onclick: sh.close }, "Seguir editando"), h("span", { class: "grow" }),
        (chk.needs_neat && !chk.neat_hint) || chk.warnings.some((w) => w.code === "entreno") ? h("button", { class: "btn primary lg", disabled: true, title: chk.needs_neat && !chk.neat_hint ? "Antes elige cómo fue el día" : "Antes resuelve el entreno detectado" }, "Cerrar día")
          : chk.has_important ? h("button", { class: "btn primary lg", onclick: () => doClose(true) }, "Cerrar igualmente") : h("button", { class: "btn primary lg", onclick: () => doClose(false) }, "Cerrar día")]);
  };
  draw();
}

function showClosure(st) {
  if (!st.closure) return;
  const c = st.closure;
  sheet(`Cierre · ${dateLabel(st.date)}`, summaryView(c.summary, h("div", { class: "note" },
    `Cerrado ${c.closed_at.slice(0, 16)}` + (c.version > 1 ? ` · versión ${c.version}` : "") + (c.forced ? " · cerrado con datos incompletos" : ""))), null);
}

function reopenSheet(date) {
  const sh = sheet("Reabrir día", [h("div", { class: "muted" }, "Podrás cambiar lo que quieras y luego tendrás que volver a cerrarlo.")],
    [h("button", { class: "btn", onclick: () => sh.close() }, "Cancelar"), h("span", { class: "grow" }),
      h("button", { class: "btn primary lg", onclick: async () => { await act(() => api("POST", `/api/days/${date}/reopen`, {}), "Día reabierto"); sh.close(); } }, "Reabrir")]);
}

// ------------------------------------------------------------- biblioteca
// Fuente de los valores de un producto (la misma lista que en su ficha)
const SRC_KINDS = [["etiqueta", "Etiqueta"], ["off", "Open Food Facts"], ["estimacion", "Estimación"]];
const srcKind = (f) => /^open food facts/i.test(f.source || "") ? "off" : f.status === "etiqueta" ? "etiqueta" : "estimacion";
function viewLibrary() {
  const c = S.catalog; if (!c) return h("div");
  if (S.libFilter == null) S.libFilter = "todo";
  const filters = [["todo", "Todo"], ["producto", "Productos"], ["receta", "Recetas"], ["supl", "Suplementos"]];
  if (!["todo", "producto", "receta", "supl", "oculto"].includes(S.libFilter)) S.libFilter = "todo";
  // De dónde salen los valores de cada producto: para repasar los que no son de una etiqueta
  const srcSel = h("select", { class: "input lib-src", onchange: (e) => { S.libSrc = e.target.value; drawGrid(); } },
    [["", "Cualquier fuente"], ...SRC_KINDS].map(([k, l]) => h("option", { value: k, selected: (S.libSrc || "") === k }, l)));
  const search = h("input", { class: "input", placeholder: "Buscar", value: S.libQuery, oninput: (e) => { S.libQuery = e.target.value; drawGrid(); } });
  const grid = h("div");
  // Orden: lo último que has añadido o cambiado primero (por defecto), lo que más apuntas (60 días) o por nombre
  if (!S.libSort) { try { S.libSort = localStorage.getItem("libSort") || "uso"; } catch (e) { S.libSort = "uso"; } }
  const when = (x) => x.updated_at || x.created_at || "";
  const byName = (a, b) => (b.favorite - a.favorite) || a.name.localeCompare(b.name, "es");
  const order = (L) => [...L].sort(S.libSort === "uso" ? (a, b) => (b.uses_60d || 0) - (a.uses_60d || 0) || when(b).localeCompare(when(a))
    : S.libSort === "nombre" ? byName : (a, b) => when(b).localeCompare(when(a)) || byName(a, b));
  const sortSeg = h("select", { class: "input lib-src lib-sort", title: "Orden", onchange: (e) => { S.libSort = e.target.value; try { localStorage.setItem("libSort", S.libSort); } catch (er) { /* sin almacenamiento */ } drawGrid(); } },
    [["reciente", "Recientes"], ["uso", "Más usados"], ["nombre", "A–Z"]].map(([k, l]) => h("option", { value: k, selected: S.libSort === k }, l)));
  const drawGrid = () => {
    const q = norm(S.libQuery), F = S.libFilter;
    const match = (n) => !q || q.split(/\s+/).filter(Boolean).every((w) => norm(n).includes(w));
    const sk = S.libSrc || "";
    const foods = c.foods.filter((f) => !f.deleted && match(f.name + " " + (f.original_name || "") + " " + (f.brand || "") + " " + (f.notes || "")) && (F === "oculto" ? f.hidden : !f.hidden) &&
      (F === "oculto" || !(f.supp_key === "pildora" || /p[ií]ldora anticonceptiva/i.test(f.name || ""))) &&  // la píldora va en Ciclo
      (!sk || (f.kind === "producto" && srcKind(f) === sk)) &&
      (F === "todo" || F === "oculto" || (F === "supl" && isSupp(f)) || (F === "producto" && f.kind === "producto") || (F === "oculto" && f.kind === "receta")));
    const tpls = c.templates.filter((t) => !t.deleted && match(t.name) && (F === "oculto" ? t.hidden : !t.hidden) && !sk && ["todo", "receta", "oculto"].includes(F));
    const secs = [];
    // «Todo»: una sola lista por lo que más usas (y lo nuevo primero si no lo has usado), con una etiqueta de qué es cada cosa
    const kindTag = (el, l) => { el.classList.add("kt"); el.append(h("span", { class: "tile-kind" }, l)); return el; };
    if (F === "todo" && !q) {
      const isT = new Set(tpls);  // el orden elegido arriba (por defecto, los más usados; lo que no se ha usado, lo más nuevo primero)
      secs.push(["Todo", order([...tpls, ...foods.filter((f) => f.kind === "producto")]).map((x) => isT.has(x) ? kindTag(tplTile(x, () => templateEditor(x)), "Receta")
        : foodTile(x, () => foodEditor(x)))]);
    } else if (tpls.length) secs.push(["Recetas", order(tpls).map((t) => tplTile(t, () => templateEditor(t)))]);
    // Recetas antiguas (un solo alimento con ingredientes): ocultas; lo ya apuntado con ellas sigue igual
    const recs = order(foods.filter((f) => f.kind === "receta")), prods = order(foods.filter((f) => f.kind === "producto"));
    if (recs.length) secs.push(["Recetas antiguas", recs.map((f) => foodTile(f, () => recipeEditor(f)))]);
    const sups = F === "todo" && !q ? [] : prods.filter(isSupp), plain = F === "todo" && !q ? [] : prods.filter((f) => !isSupp(f));
    if (sups.length && ["todo", "supl", "revisar", "oculto", "pendiente"].includes(F)) secs.push(["Suplementos", sups.map((f) => foodTile(f, () => foodEditor(f)))]);
    if (plain.length && !["receta", "supl"].includes(F)) secs.push(["Productos", plain.map((f) => foodTile(f, () => foodEditor(f)))]);
    if (F === "supl" && !sups.length) secs.push(["Suplementos", [h("button", { class: "tile add-supp", onclick: () => suppCatalogSheet() }, h("b", null, "+ Añadir un suplemento"), h("span", { class: "faint" }, "creatina, vitaminas… (la dosis como ración)"))]]);
    grid.replaceChildren(...(secs.length ? secs.map(([t, tiles]) => [h("div", { class: "sec-t" }, `${t} · ${tiles.length}`), h("div", { class: "tiles" }, tiles)]).flat()
      : [h("div", { class: "muted", style: { padding: "20px 0" } }, "Nada por aquí.")]));
  };
  const chips = h("div", { class: "chips" }, filters.map(([k, l]) => h("button", { class: "chip" + (S.libFilter === k ? " on" : ""), onclick: () => { S.libFilter = k; render(); } }, l)));
  drawGrid();
  // Cabecera: buscar y «+ Nuevo»; debajo, el tipo; y a la derecha, pequeños, el orden y la fuente
  const newBtn = h("button", { class: "btn primary lib-new", onclick: (e) => { e.stopPropagation(); newMenu(e.currentTarget); } }, icon("plus"), h("span", null, "Nuevo"));
  const newMenu = (anchor) => {
    const old = document.querySelector(".lib-menu"); if (old) { old.remove(); return; }
    const m = h("div", { class: "acct-menu lib-menu" }, [["Producto", () => foodEditor(null)], ["Receta", () => templateEditor(null)], ["Suplemento", () => suppCatalogSheet()]]
      .map(([l, fn]) => h("button", { onclick: () => { m.remove(); fn(); } }, l)));
    document.body.append(m); const r = anchor.getBoundingClientRect();
    m.style.top = r.bottom + 6 + "px"; m.style.right = Math.max(8, window.innerWidth - r.right) + "px";
    setTimeout(() => document.addEventListener("click", function off(ev) { if (!m.contains(ev.target)) { m.remove(); document.removeEventListener("click", off); } }), 0);
  };
  return h("div", { class: "lib" },
    h("div", { class: "lib-top" }, h("div", { class: "search grow" }, icon("search"), search),
      h("button", { class: "btn lib-scan", title: "Escanear un código de barras", "aria-label": "Escanear código de barras", onclick: () => scanNewProduct() }, icon("barcode")), newBtn),
    h("div", { class: "lib-bar" }, chips, h("div", { class: "lib-tools" }, srcSel, sortSeg)),
    grid);
}

const numIn = (val, ph = "?") => h("input", { class: "input num", inputMode: "decimal", value: val == null ? "" : String(val).replace(".", ","), placeholder: ph });

// ---- Suplementos: cuándo se toma cada uno (cada día, algunos días, de fiesta, de entreno o cuando lo apunte), hora y aviso, y ciclo
const WD = ["L", "M", "X", "J", "V", "S", "D"];
const SUPP_OPTS = [["diario", "Cada día"], ["dias", "Algunos días de la semana"], ["fiesta", "Los días de fiesta", "Dos tomas: antes de salir y al volver"],
  ["entreno", "Los días de entreno"], ["manual", "Cuando yo lo apunte", "Sin recordatorio"]];
function suppSchedule(f) {
  let when = f.supp_when || "diario", days = new Set(String(f.supp_days || "").split(",").filter((x) => x !== "").map(Number));
  const tp = timePill(f.supp_time ? f.supp_time.slice(0, 5) : "", false), time = tp.input;
  const notify = h("input", { type: "checkbox", class: "mv-sw", checked: f.supp_notify == null ? true : !!f.supp_notify });
  // el texto de «Avisarme» cambia con la hora y el interruptor
  time.addEventListener("change", () => draw()); notify.addEventListener("change", () => draw());
  const cyc = /^(\d+)\+(\d+)$/.exec(f.supp_cycle || "");
  const cycOn = h("input", { type: "checkbox", class: "mv-sw", checked: !!cyc });
  const cOn = h("input", { class: "input num", inputMode: "numeric", value: cyc ? cyc[1] : "21" }), cOff = h("input", { class: "input num", inputMode: "numeric", value: cyc ? cyc[2] : "7" });
  const cStart = h("input", { class: "input", type: "date", value: f.supp_cycle_start || todayISO() });
  // Lo que se pregunta es lo fácil de saber: qué día empieza (o empezó) tu semana de descanso; el inicio del ciclo sale solo
  const restIn = h("input", { class: "input", type: "date" });
  const diffD = (a, b) => Math.round((new Date(a + "T12:00") - new Date(b + "T12:00")) / 864e5);
  const syncRest = () => { const on = parseInt(cOn.value), off = parseInt(cOff.value), st = cStart.value; if (!(on > 0 && off > 0 && st)) return;
    const L = on + off, k = Math.max(0, Math.ceil((diffD(todayISO(), st) - on - off + 1) / L)); restIn.value = addDays(st, on + k * L); };
  restIn.addEventListener("change", () => { const on = parseInt(cOn.value); if (restIn.value && on > 0) { cStart.value = addDays(restIn.value, -on); draw(); } });
  const box = h("div", { class: "supp-sched" });
  const draw = () => { syncRest(); box.replaceChildren(...[
    h("div", { class: "sec-t" }, "Cuándo se toma"),
    SUPP_OPTS.map(([k, t, d]) => h("div", { class: "opt" + (when === k ? " on" : ""), onclick: (e) => { if (e.target.closest(".wd")) return; when = k; draw(); } },
      h("span", { class: "rd" }), h("span", { class: "grow" }, h("b", null, t), d ? h("span", { class: "faint" }, d) : null,
        k === "dias" && when === "dias" ? h("span", { class: "wd" }, WD.map((x, i) => h("button", { type: "button", class: days.has(i) ? "on" : "", onclick: () => { days.has(i) ? days.delete(i) : days.add(i); draw(); } }, x))) : null))),
    // Hora y aviso juntos: sin hora no hay aviso a una hora (solo el recordatorio al cerrar el día), y así lo dice
    when !== "manual" ? h("div", { class: "supp-when" },
      h("div", { class: "sw-row" }, h("span", { class: "grow" }, h("b", null, "Hora"), h("span", { class: "faint sm" }, time.value ? "La de siempre: la propone al apuntarlo" : "Opcional")), tp.el),
      h("label", { class: "sw-row" }, h("span", { class: "grow" }, h("b", null, "Avisarme"), h("span", { class: "faint sm" }, !notify.checked ? "Sin avisos" : time.value ? `A las ${time.value.slice(0, 5)} si no lo has tomado (con «Recuérdamelo en 1 h»)` : "Pon una hora para que te avise; sin hora, solo te lo recuerda al cerrar el día")), notify)) : null,
    // Días de descanso (21+7…): era para la píldora, que ahora va en Ciclo. Solo sale si este suplemento ya los tenía.
    when !== "manual" && cyc ? h("label", { class: "mv-type", style: { marginTop: "8px" } }, h("span", { class: "grow" }, h("b", null, "Con días de descanso"), h("span", { class: "faint sm" }, "Semanas sí y semanas no")), cycOn) : null,
    when !== "manual" && cycOn.checked ? h("div", { class: "grid3", style: { marginTop: "8px" } }, field("Días de toma", cOn), field("De descanso", cOff), field("Descanso desde", restIn)) : null,
    when !== "manual" && cycOn.checked ? cyclePreview() : null].flat().filter(Boolean)); };
  // Las próximas semanas: qué días toca y cuáles son de descanso. Tocando un día, el descanso empieza ese día.
  function cyclePreview() {
    const on = parseInt(cOn.value), off = parseInt(cOff.value), st = cStart.value;
    if (!(on > 0 && off > 0 && st)) return null;
    const t = todayISO(), dow = (iso) => (new Date(iso + "T12:00").getDay() + 6) % 7, diff = (a, b) => Math.round((new Date(a + "T12:00") - new Date(b + "T12:00")) / 864e5);
    const state = (d) => { const k = diff(d, st); if (k < 0) return "pre"; const m = k % (on + off); return m < on ? "take" : "rest"; };
    const wdOk = (d) => when !== "dias" || days.has(dow(d));
    const g = h("div", { class: "sst-cal cyc" }, ["L", "M", "X", "J", "V", "S", "D"].map((d) => h("span", { class: "sst-wd" }, d)));
    const first = addDays(t, -dow(t));
    for (let i = 0; i < 35; i++) {
      const d = addDays(first, i), s_ = state(d), n = +d.slice(8);
      g.append(h("span", { class: "sst-d " + (s_ === "take" && wdOk(d) ? "ok" : s_ === "rest" ? "rest" : "off") + (d === t ? " today" : ""), title: dateLabel(d) + (s_ === "rest" ? " · descanso" : s_ === "take" ? " · toca" : ""),
        onclick: () => { cStart.value = addDays(d, -on); draw(); } }, n === 1 ? h("b", null, dateLabel(d, { month: "short" }).replace(".", "")) : String(n)));
    }
    return h("div", { class: "cyc-prev" }, g, h("div", { class: "sst-leg" }, h("span", null, h("i", { class: "sst-d ok" }), "Toca"), h("span", null, h("i", { class: "sst-d rest" }), "Descanso"),
      h("span", { class: "faint" }, "Toca el primer día de tu descanso para colocarlo")));
  }
  cycOn.addEventListener("change", draw);
  for (const el of [cOn, cOff]) el.addEventListener("change", draw);
  draw();
  return { el: box, data: () => ({ supp_when: when, supp_days: [...days].sort().join(","), supp_time: time.value || null, supp_notify: notify.checked,
    supp_cycle: cycOn.checked && parseInt(cOn.value) > 0 && parseInt(cOff.value) > 0 ? `${parseInt(cOn.value)}+${parseInt(cOff.value)}` : null, supp_cycle_start: cycOn.checked ? cStart.value || null : null }) };
}
// Añadir un suplemento: del catálogo (con su dosis, cuándo y su dibujo) o a mano
async function suppCatalogSheet() {
  const list = await api("GET", "/api/supplements/catalog").catch((e) => { toast(e.message, { error: true }); return null; });
  if (!list) return;
  let q = "";
  const inp = h("input", { class: "input", placeholder: "Buscar: creatina, B12, hierro…", oninput: (e) => { q = e.target.value.trim().toLowerCase(); draw(); } });
  const box = h("div", { class: "catl" });
  const add = async (x) => { const f = await act(() => api("POST", "/api/supplements/catalog/" + x.key, {}), x.name + " añadido"); if (f) { sh.close(); } };
  const draw = () => box.replaceChildren(...list.filter((x) => !q || (x.name + " " + x.notes).toLowerCase().includes(q)).map((x) =>
    h("div", { class: "cat" }, h("img", { class: "cat-img", src: x.img, alt: "" }), h("span", { class: "grow" }, h("b", null, x.name), h("span", { class: "faint" }, `${x.dose} · ${x.when_txt}`)),
      x.added ? h("span", { class: "faint sm" }, "Ya lo tienes") : h("button", { class: "btn sm", onclick: () => add(x) }, "Añadir"))));
  draw();
  const sh = sheet("Añadir suplemento", [inp, h("div", { class: "sec-t" }, "Del catálogo"), box,
    h("button", { class: "btn ghost", style: { marginTop: "12px" }, onclick: () => { sh.close(); foodEditor(null, { supp: true }); } }, "+ Crear uno a mano")], null,
    { sub: "Con su dosis, horario e ilustración" });
  setTimeout(() => inp.focus(), 50);
}
// Valores y medidas de un producto. Los valores van por 100 g (o 100 ml), como en la etiqueta; cada medida («1 lata»,
// «1 cucharada») es solo su peso y sus valores salen solos. Lo que no se pesa (una cápsula, un plato de bar) va «por unidad».
// Una medida sin peso puede llevar sus propios valores (p. ej. «1 pico» si no sabes cuánto pesa).
const MK = ["kcal", "protein_g", "carbs_g", "fat_g"], MKL = { kcal: "kcal", protein_g: "Proteína", carbs_g: "Carbos", fat_g: "Grasas" };
const r1 = (v) => v == null ? null : Math.round(v * 10) / 10;
function measuresEditor(f, onDirty, onUnlock) {
  const P = (f.portions || []).filter((p) => !p.deleted);
  const isW = (p) => p && ["g", "ml"].includes(p.unit) && p.amount > 0;
  const base0 = P.find((p) => p.is_default && isW(p)) || P.find(isW) || null;
  let mode = base0 ? base0.unit : P.length ? "ud" : "g";
  const unit0 = base0 ? null : (P.find((p) => p.is_default) || P[0] || null);
  const per100 = (p, k) => p[k] == null ? null : r1((p[k] * 100) / p.amount);
  const vIn = {};
  for (const k of MK) { vIn[k] = numIn(base0 ? per100(base0, k) : unit0 ? unit0[k] : null); vIn[k].addEventListener("input", () => { refresh(); onDirty(); }); }
  const unitLabel = h("input", { class: "input", value: unit0 ? unit0.label : "1 unidad", placeholder: "p. ej. 1 cápsula" });
  const baseId = base0 && Math.abs(base0.amount - 100) < 1e-6 ? base0.id : null;  // la base que no era de 100 (p. ej. «1 ración (30 g)») sigue como medida
  const deleted = [], meds = [];
  let locked = false, def = null;  // def: la medida por defecto (objeto) o null
  // Cada medida se construye una vez (si se rehiciera al escribir, el móvil cerraría el teclado en cada letra)
  // Medida de antes sin peso pero con sus kcal (p. ej. «1 tortita», 25 kcal): su peso sale de las kcal por 100 (se puede cambiar)
  const guessW = (m) => { if (!m.legacy || mode === "ud" || parseNum(m.amt.value) > 0) return; const b100 = parseNum(vIn.kcal.value);
    if (b100 > 0 && m.kcal0 > 0) m.amt.value = String(Math.round((1000 * m.kcal0) / b100) / 10).replace(".", ","); };
  const addMed = (p, fresh) => {
    // se ve solo el nombre («lata»); al guardar queda «1 lata (330 ml)»
    let shown = isW(p) ? (p.label || "").replace(/\s*\(\s*[\d.,]+\s*(g|ml)\s*\)\s*$/i, "").replace(/^1\s+/, "") : (p.label || "");
    if (/^[\d.,]+\s*(g|ml)$/i.test(shown)) shown = "";
    const m = { id: p.id || null, legacy: !!p.id && !isW(p) && MK.some((k) => p[k] != null), label: h("input", { class: "input", value: shown, placeholder: "lata, cucharada…" }),
      amt: numIn(isW(p) ? p.amount : null, mode === "ml" ? "ml" : "g"), own: {} };
    for (const k of MK) m.own[k] = numIn(isW(p) ? null : p[k]);
    m.kcal0 = isW(p) ? null : p.kcal;
    guessW(m);
    m.unitTx = h("span", null, mode);
    m.wEl = h("label", { class: "med-w" }, m.amt, m.unitTx);
    m.star = h("button", { type: "button", class: "med-rd", title: "Por defecto al añadirlo", "aria-label": "Por defecto", onclick: () => { def = m; refresh(); onDirty(); } });
    m.vEl = h("div", { class: "med-v num" });
    m.ownEl = h("div", { class: "med-own" }, h("div", { class: "grid4" }, MK.map((k) => field(MKL[k], m.own[k]))));
    m.x = h("button", { type: "button", class: "icon-btn med-x", title: "Quitar esta medida", onclick: () => {
      const i = meds.indexOf(m); if (i < 0) return; if (m.id) deleted.push(m.id); meds.splice(i, 1); if (def === m) def = null; drawMeds(); onDirty(); } }, icon("x"));
    m.el = h("div", { class: "med" }, h("div", { class: "med-top" }, m.star, m.label, m.wEl, m.x), m.ownEl);
    for (const el of [m.label, m.amt, ...Object.values(m.own)]) el.addEventListener("input", () => { refresh(); onDirty(); });
    meds.push(m); if (fresh) { drawMeds(); setTimeout(() => m.label.focus(), 30); }
    return m;
  };
  for (const p of P) if (p !== unit0 && p.id !== baseId) addMed(p);
  { const k = f.default_unit || ""; def = meds.find((m) => m.id && "p:" + m.id === k) || null;
    if (!def && !k && base0 && base0.id !== baseId) def = meds.find((m) => m.id === base0.id) || null; }
  // Por defecto al añadir, sin elegir nada: la primera medida que sea una unidad (lata, barrita, rebanada…); si solo está
  // el paquete o el envase entero, los gramos
  const isWhole = (m) => /^(1\s+)?(paquete|envase|caja|bolsa entera|tarro)\b/i.test(m.label.value.trim()) && !(mode === "ml" && parseNum(m.amt.value) <= 500);
  // Con varias medidas, el círculo de la izquierda elige cuál (si no se elige, la regla de arriba)
  const defMed = () => (mode === "ud" ? null : meds.length > 1 && def && meds.includes(def) ? def : meds.find((m) => m.label.value.trim() && parseNum(m.amt.value) > 0 && !isWhole(m)) || null);
  const vals = () => Object.fromEntries(MK.map((k) => [k, parseNum(vIn[k].value)]));
  const calc = (m) => { const a = parseNum(m.amt.value), v = vals();
    return a > 0 && mode !== "ud" ? Object.fromEntries(MK.map((k) => [k, v[k] == null || Number.isNaN(v[k]) ? null : r1((v[k] * a) / 100)])) : null; };
  const modeSel = h("select", { class: "mx-mode", title: "Cómo vienen los valores en la etiqueta" },
    [["g", "por 100 g"], ["ml", "por 100 ml"], ["ud", "por unidad"]].map(([k, l]) => h("option", { value: k, selected: k === mode }, l)));
  modeSel.addEventListener("change", () => { mode = modeSel.value; drawVals(); drawMeds(); onDirty(); });
  const lockLnk = h("button", { type: "button", class: "mx-lock hidden", title: "Los valores vienen de Open Food Facts", onclick: () => onUnlock && onUnlock() }, icon("lock"), "Open Food Facts · ", h("u", null, "editar"));
  const valsBox = h("div"), medsBox = h("div", { class: "meds" }), legend = h("span", { class: "med-leg hidden" }, h("i"), "por defecto");
  const addBtn = h("button", { type: "button", class: "add-row", onclick: () => addMed({}, true) }, icon("plus"), "Añadir medida");
  function refresh() {
    const dm = defMed();
    legend.classList.add("hidden");
    meds.forEach((m) => {
      const c = calc(m), hasW = parseNum(m.amt.value) > 0;
      m.wEl.classList.toggle("hidden", mode === "ud"); m.unitTx.textContent = mode; m.amt.placeholder = mode === "ml" ? "ml" : "g";
      m.vEl.classList.add("hidden"); m.ownEl.classList.toggle("hidden", !!c || mode !== "ud");  // una medida es su nombre y lo que pesa: sus valores salen de los gramos
      if (c) m.vEl.textContent = `${c.kcal == null ? "?" : fmt(c.kcal)} kcal · P ${c.protein_g == null ? "?" : fmt(c.protein_g, 1)} · C ${c.carbs_g == null ? "?" : fmt(c.carbs_g, 1)} · G ${c.fat_g == null ? "?" : fmt(c.fat_g, 1)}`;
      m.star.classList.toggle("hidden", meds.length < 2 || mode === "ud"); m.star.classList.toggle("on", dm === m);
      m.el.classList.toggle("def", dm === m);
    });
  }
  function drawMeds() {
    medsBox.replaceChildren(...meds.map((m) => m.el));
    refresh(); lockApply();
  }
  const drawVals = () => valsBox.replaceChildren(...[mode === "ud" ? field("Una unidad es", unitLabel) : null,
    h("div", { class: "mx-vals" }, MK.map((k) => field(MKL[k], vIn[k])))].filter(Boolean));
  function lockApply() { for (const k of MK) vIn[k].disabled = locked; unitLabel.disabled = locked; modeSel.disabled = locked; lockLnk.classList.toggle("hidden", !locked); }
  drawVals(); drawMeds();
  const el = h("div", { class: "mx" },
    h("div", { class: "mx-h" }, h("b", null, "Valores"), modeSel, h("span", { class: "grow" }), lockLnk), valsBox,
    h("div", { class: "mx-h mx-h2" }, h("b", null, "Medidas")), medsBox, addBtn);
  return {
    el,
    lock(on) { locked = on; lockApply(); },
    complete: () => MK.every((k) => vIn[k].value.trim() !== ""),
    // Lo que trae Open Food Facts: valores por 100 y su ración o unidad («1 lata (500 ml)»)
    fromOff(o) {
      mode = o.unit === "ml" ? "ml" : "g"; modeSel.value = mode;
      for (const k of MK) vIn[k].value = o.per100[k] == null ? "" : String(o.per100[k]).replace(".", ",");
      meds.forEach(guessW);
      if (o.serving) {
        let m = meds.find((x) => Math.abs((parseNum(x.amt.value) || 0) - o.serving.amount) < 0.6);
        if (!m) m = addMed({ label: o.serving.label.replace(/\s*\([^)]*\)\s*$/, ""), amount: o.serving.amount, unit: mode });
        else if (!m.label.value.trim()) m.label.value = o.serving.label;
        if (o.serving.per_unit) def = m;
      }
      drawVals(); drawMeds();
    },
    data(quality) {
      const v = vals(); if (Object.values(v).some(Number.isNaN)) return { error: "Hay un número no válido" };
      if (MK.every((k) => v[k] == null)) return { error: "Faltan los valores: pon al menos las kcal" };
      // Sin kcal pero con los tres macros: las kcal salen de ellos (4 · proteína + 4 · carbohidratos + 9 · grasas)
      if (v.kcal == null && v.protein_g != null && v.carbs_g != null && v.fat_g != null) v.kcal = Math.round(4 * v.protein_g + 4 * v.carbs_g + 9 * v.fat_g);
      const out = [], dm = defMed();
      if (mode === "ud") out.push({ id: unit0 ? unit0.id : null, label: unitLabel.value.trim() || "1 unidad", amount: 1, unit: "ud", quality, is_default: true, ...v, ...(!(unit0 && unit0.id) ? { by_unit: true } : {}) });
      else out.push({ id: baseId, label: "100 " + mode, amount: 100, unit: mode, quality, is_default: true, ...v });
      if (mode !== "ud" && unit0 && unit0.id) deleted.push(unit0.id);
      if (mode === "ud" && baseId) deleted.push(baseId);
      for (const m of meds) {
        const a = parseNum(m.amt.value), c = calc(m), own = Object.fromEntries(MK.map((k) => [k, parseNum(m.own[k].value)]));
        if (Number.isNaN(a) || Object.values(own).some(Number.isNaN)) return { error: "Hay un número no válido en las medidas" };
        let label = m.label.value.trim();
        if (!label && !a) continue;  // fila vacía
        if (!label) return { error: `Ponle nombre a la medida de ${fmt(a)} ${mode}` };
        else if (c) label = `${/^\d/.test(label) ? "" : "1 "}${label.replace(/\s*\([^)]*\)\s*$/, "")} (${fmt(a)} ${mode})`;  // «lata» → «1 lata (330 ml)»
        if (!c && mode !== "ud") return { error: `Pon cuánto pesa «${label}»` };
        if (!c && MK.every((k) => own[k] == null)) return { error: `Pon los valores de «${label}»` };
        out.push({ id: m.id, label, amount: c ? a : null, unit: c ? mode : "ud", quality, is_default: false, ...(c || own), ...(dm === m && !m.id ? { by_unit: true } : {}) });
      }
      for (const id of deleted) out.push({ id, deleted: true });
      const default_unit = dm ? (dm.id ? "p:" + dm.id : undefined) : mode === "ud" ? (unit0 && unit0.id ? "p:" + unit0.id : undefined) : "";
      return { portions: out, default_unit };
    },
  };
}
function foodEditor(f, opt = {}) {
  const isNew = !f;
  f = f || (opt.supp ? { name: "", status: "etiqueta", category: "Suplemento", brand: "", source: "", notes: "", portions: [{ label: "1 dosis", amount: 5, unit: "g", kcal: 0, protein_g: 0, carbs_g: 0, fat_g: 0, quality: "etiqueta", is_default: 1 }] }
    : { name: "", status: "etiqueta", category: "", brand: "", source: "", notes: "", portions: [{ label: "100 g", amount: 100, unit: "g", quality: "etiqueta", is_default: 1 }] });
  const name = h("input", { class: "input ed-name", value: f.name, placeholder: "Nombre" });
  const cats = [...new Set(S.catalog.foods.map((x) => x.category).filter(Boolean))].sort();
  const cat = h("input", { class: "input", value: f.category || "", list: "cats", placeholder: "Categoría" });
  const dl = h("datalist", { id: "cats" }, cats.map((c) => h("option", { value: c })));
  const brand = h("input", { class: "input", value: f.brand || "", placeholder: "Marca (opcional)" });
  // De dónde salen los valores: de la etiqueta (a mano), de Open Food Facts (la etiqueta, por su código) o estimados. Con eso, su estado.
  const src0 = f.source || "";
  let offCode = (src0.match(/(\d{8,14})/) || [])[1] || null;
  // El código de antes, si lo cambias por otro al completarlo con Open Food Facts: se guarda por si quieres volver a él
  let oldCode = f.old_code || null;
  const srcKind0 = /^open food facts/i.test(src0) ? "off" : isNew || f.status === "etiqueta" ? "etiqueta" : "estimacion";
  const srcSel = new EventTarget(); srcSel.value = srcKind0;
  // Dos opciones (Etiqueta / Estimación). Con Etiqueta: si tiene código de Open Food Facts, viene de ahí (sin casilla); si no, se puede escanear
  const srcSeg = h("div", { class: "src-box" });
  const setSrc = (k) => { if (srcSel.value === k) return; srcSel.value = k; srcSel.dispatchEvent(new Event("change")); dirtyF(); };
  const drawSrc = () => {
    const lbl = srcSel.value !== "estimacion";
    srcSeg.replaceChildren(...[
      h("div", { class: "seg full src-seg" }, [["etiqueta", "Etiqueta", lbl], ["estimacion", "Estimación", !lbl]].map(([k, l, on]) =>
        h("button", { type: "button", class: on ? "on" : "", onclick: () => !on && setSrc(k === "etiqueta" && offCode ? "off" : k) }, l))),
      lbl && offCode ? h("div", { class: "ean-row" }, icon("barcode"), h("div", { class: "grow" }, h("small", null, srcSel.value === "off" ? "Open Food Facts · código de barras" : "Código de barras · valores tuyos"), h("b", { class: "num" }, offCode)),
        h("button", { type: "button", class: "btn sm", onclick: async () => { try { await navigator.clipboard.writeText(offCode); toast("Código copiado"); } catch (_) { toast(offCode); } } }, "Copiar"))
        : null,
      oldCode && oldCode !== offCode ? h("div", { class: "ean-row old" }, icon("barcode"), h("div", { class: "grow" }, h("small", null, "Código anterior"), h("b", { class: "num" }, oldCode)),
        h("button", { type: "button", class: "btn sm", title: "Volver a usar este código", onclick: () => { const c = oldCode; oldCode = offCode; offCode = c; dirtyF(); drawSrc(); } }, "Recuperar"),
        h("button", { type: "button", class: "btn sm ghost", title: "Olvidar este código", onclick: () => { oldCode = null; dirtyF(); drawSrc(); } }, "Quitar"))
        : null].filter(Boolean));
  };
  srcSel.addEventListener("change", drawSrc); drawSrc();
  const status = { get value() { return srcSel.value === "estimacion" ? "estimacion" : "etiqueta"; }, set value(_) {} };
  const sourceText = () => ({ etiqueta: /^cat[aá]logo/i.test(src0) ? src0 : "Etiqueta" + (offCode ? " · " + offCode : ""), off: "Open Food Facts" + (offCode ? " · " + offCode : ""), estimacion: /^(etiqueta|open food facts)/i.test(src0) || !src0 ? "Estimación" : src0 })[srcSel.value];
  // Descripción interna: solo en la ficha del producto (no al añadirlo al día); sirve para encontrarlo al buscar
  const notes = h("textarea", { class: "input", rows: 2, placeholder: "Aspecto, envase, dónde se compra…" }, f.notes || "");
  // Bebidas con alcohol: el % vol de la etiqueta (con él, los gramos de alcohol de lo que apuntas)
  const alc = h("input", { class: "input num", inputMode: "decimal", placeholder: "—", value: f.alcohol_pct != null ? String(f.alcohol_pct).replace(".", ",") : "" });
  const alcHint = h("div", { class: "faint sm alc-hint" });
  const drawAlc = () => { const v = parseNum(alc.value), u = (f.units || []).find((x) => x.unit === "ml" && x.amount) || (f.units || []).find((x) => x.unit === "g" && x.amount);
    alcHint.textContent = v > 0 ? (u ? `${u.label} = ${fmt(u.amount * v / 100 * 0.789, 1)} g de alcohol` : `100 ml = ${fmt(100 * v / 100 * 0.789, 1)} g de alcohol`) : "Solo en bebidas con alcohol: el % vol de la etiqueta."; };
  alc.addEventListener("input", drawAlc); drawAlc();
  const dirtyF = () => { if (typeof sh !== "undefined" && sh && sh.markDirty) sh.markDirty(); };
  // Valores de Open Food Facts: bloqueados; «editar» los pasa a mano (y la fuente deja de ser Open Food Facts)
  // Editar los valores de Open Food Facts: pasan a ser tuyos (Etiqueta) y el código de barras se queda
  const mx = measuresEditor(f, dirtyF, () => { srcSel.value = "etiqueta"; srcSel.dispatchEvent(new Event("change")); dirtyF(); });
  const orig = !isNew && (f.original_name || f.historical_text || f.import_note) ? h("details", { style: { marginTop: "12px" } }, h("summary", null, "Origen e historial del dato"),
    h("pre", { class: "orig" }, [f.original_name && "Nombre original: " + f.original_name, f.previous_name && "Nombre anterior: " + f.previous_name, f.code && "Código: " + f.code,
      f.import_note && "Nota de importación: " + f.import_note, f.historical_text && "Referencia histórica:\n" + f.historical_text].filter(Boolean).join("\n\n"))) : null;
  let pendingImg = null, completeBtn = null, applyLock = () => {};
  const ph = photoField({
    name: () => name.value || f.name, cat: () => cat.value || f.category, src: () => pendingImg || f.image,
    credit: () => f.image_source && !pendingImg ? "Foto: " + (/^https?:/.test(f.image_source) ? "Open Food Facts (CC BY-SA)" : f.image_source) : null,
    save: async (url) => { if (isNew) { pendingImg = url; offImg = null; return; }
      const r = await api("POST", `/api/foods/${f.id}/image`, { data_url: url }); f.image = r.image; f.image_source = null; pendingImg = null; loadCatalog().then(render).catch(() => {}); },
    remove: async () => { if (pendingImg) { pendingImg = null; offImg = null; return; }
      await act(() => api("DELETE", `/api/foods/${f.id}/image`), "Foto quitada"); f.image = null; },
  });
  const photoBox = ph.el, drawPhoto = ph.draw;
  // Código de barras o enlace de Open Food Facts: rellena nombre, marca, valores por 100 g, la ración y la foto (si no tiene)
  let offImg = null;
  const offNote = h("div", { class: "note hidden" });
  const applyOff = (o) => {
    if (typeof sh !== "undefined" && sh.markDirty) sh.markDirty();
    if (!name.value.trim() || isNew) name.value = o.name || name.value;
    if (!brand.value.trim() && o.brand) brand.value = o.brand;
    if (o.alcohol_pct && !alc.value.trim()) { alc.value = String(o.alcohol_pct).replace(".", ","); drawAlc(); }
    if (offCode && o.code && o.code !== offCode) oldCode = offCode;
    offCode = o.code; srcSel.value = "off"; drawSrc();
    if (completeBtn) completeBtn.classList.add("hidden");
    setTimeout(() => applyLock(), 0);
    mx.fromOff(o);
    const hadPhoto = !!(f.image || pendingImg);
    if (o.image_url && !hadPhoto) { offImg = o.image_url; pendingImg = o.image_url; drawPhoto(); }
    // Solo si hay algo que hacer: Open Food Facts no trae (todos) sus valores
    offNote.className = "note warn off-found" + (o.complete ? " hidden" : "");
    offNote.replaceChildren(Object.values(o.per100).every((x) => x == null) ? "Open Food Facts no tiene sus valores nutricionales" : "A Open Food Facts le faltan valores");
    if (o.image_url && hadPhoto) offNote.append(h("div", { class: "off-photo" }, h("img", { src: o.image_url, alt: "" }), h("span", null, "Foto de Open Food Facts"),
      h("button", { type: "button", class: "btn sm", onclick: (e) => { offImg = o.image_url; pendingImg = o.image_url; drawPhoto(); e.currentTarget.parentNode.remove(); toast("Se cambiará al guardar"); } }, "Usar esta foto")));
  };
  // Solo si aún no viene de Open Food Facts (al completarlo, desaparece)
  // Solo si los valores son estimados (elegido en «Valores», aunque aún no se haya guardado)
  // En un producto nuevo es la forma rápida de crearlo (escanear y listo); en uno ya creado, de completarlo
  completeBtn = !opt.supp && !/suplement/i.test(f.category || "") ? h("button", { type: "button", class: "off-cta", onclick: () => {
    const m = sheet(isNew ? "Escanear código de barras" : "Completar producto", offChooser((o) => { m.close(); applyOff(o); }, false, null, f.id), null, { sub: "Con el código de barras o el enlace de Open Food Facts: valores, ración y foto" });
  } }, h("span", { class: "off-ic" }, icon("barcode")), h("span", null, h("b", null, isNew ? "Escanear código de barras" : "Completar con código de barras"), h("small", null, isNew ? "Rellena nombre, valores, medidas y foto" : "Valores, ración y foto de Open Food Facts")), h("span", { class: "chev" }, icon("right"))) : null;
  // Sale mientras no esté marcado «De Open Food Facts» (aparece o se va al momento, sin guardar)
  if (completeBtn) { const showCta = () => completeBtn.classList.toggle("hidden", srcSel.value === "off"); srcSel.addEventListener("change", showCta); showCta(); }
  // Suplementos: «Cuándo se toma» (sale si la categoría es Suplemento)
  const sched = suppSchedule(f);
  sched.el.addEventListener("click", (e) => { if (e.target.closest(".opt, button, .wd, .sst-d")) dirtyF(); });  // elegir «cuándo» no es un input
  const showSched = () => sched.el.classList.toggle("hidden", !/suplement/i.test(cat.value));
  cat.addEventListener("input", showSched); showSched();
  // Si los valores vienen de Open Food Facts, quedan bloqueados; para cambiarlos se pasa a «a mano» (y deja de ser de Open Food Facts)
  applyLock = () => mx.lock(srcSel.value === "off" && mx.complete());  // si a Open Food Facts le faltan valores, se pueden poner a mano
  srcSel.addEventListener("change", () => applyLock());
  // Lo importante a la vista (foto, nombre, valores y medidas); lo demás, en «Más datos»
  const more = h("details", { class: "fe-more" }, h("summary", null, "Más"),
    h("div", { class: "grid2" }, field("Marca", brand), field("Categoría", cat)),
    h("div", { class: "gap-top" }, field("Descripción", notes)),
    h("div", { class: "gap-top" }, field("Alcohol (% vol)", alc), alcHint), orig);
  const body = [dl, completeBtn, offNote,
    edHead(name, photoBox),
    mx.el, h("div", { class: "gap-top src-field" }, field("Origen de los valores", srcSeg)), sched.el, more];
  const save = async (accept) => {
    const md = mx.data(status.value);
    if (md.error) return toast(md.error, { error: true });
    // ¿ya lo tienes? (mismo nombre y marca)
    const twin = isNew && !(opt.off && opt.off.allow_dup) && (S.catalog.foods || []).find((x) => !x.deleted && norm(x.name) === norm(name.value.trim()) && norm(x.brand || "") === norm(brand.value.trim()));
    if (twin && !confirm(`Ya tienes «${dname(twin)}». ¿Crear otro igualmente?`)) return;
    const portions = md.portions;
    const data = { ...(/suplement/i.test(cat.value) ? sched.data() : {}), ...((opt.off && opt.off.allow_dup) || twin ? { allow_dup: true } : {}), name: name.value.trim(), category: cat.value.trim() || null, brand: brand.value.trim() || null, status: status.value, source: sourceText(), notes: notes.value.trim() || null, portions, alcohol_pct: parseNum(alc.value) || null, ...(!isNew || oldCode ? { old_code: oldCode && oldCode !== offCode ? oldCode : null } : {}), ...(accept === true ? { reviewed: true } : {}), ...(!isNew && md.default_unit !== undefined ? { default_unit: md.default_unit || null } : {}) };
    if (isNew) {
      const created = await act(() => api("POST", "/api/foods", data), "Producto creado");
      if (pendingImg && created) {
        if (offImg && pendingImg === offImg) offPhotoBg(created.id, offImg);  // la foto de Open Food Facts la descarga el servidor sin hacer esperar
        else await act(() => api("POST", `/api/foods/${created.id}/image`, { data_url: pendingImg }));
      }
    } else {
      await act(() => api("PUT", "/api/foods/" + f.id, { ...data, apply_open_days: true }), "Guardado");  // corregir un producto corrige lo ya apuntado
      if (offImg && pendingImg === offImg) offPhotoBg(f.id, offImg);
    }
    sh.close();
    if (opt.onSaved) opt.onSaved();
  };
  const fullOpts = { wide: true, sub: reviewSub(isNew, f) };
  const formFoot = () => [h("span", { class: "grow" }), ...saveButtons(isNew, f, save)];
  if (false) {  // antes: un paso previo solo para el código de barras (ahora el escáner va arriba del formulario)
    // Nuevo producto: primero el código de barras (cámara, código o enlace); a mano, con un botón
    const sh = sheet("Nuevo producto", [offChooser((o) => { sh.close(); foodEditor(null, { ...opt, manual: true, off: o }); }, true, () => { sh.close(); foodEditor(null, { ...opt, manual: true }); })],
      [h("span", { class: "grow" }), h("button", { class: "btn", onclick: () => { sh.close(); foodEditor(null, { ...opt, manual: true }); } }, "Rellenar a mano")],
      { sub: "Escanea el código de barras o pega el enlace de Open Food Facts" });
    return;
  }
  const sh = sheet(isNew ? "Nuevo producto" : f.name, body, [
    !isNew ? h("button", { class: "btn ghost danger", onclick: () => deleteFoodSheet(f, () => sh.close()) }, "Eliminar") : null,
    h("span", { class: "grow" }), ...saveButtons(isNew, f, save, () => sh)], { wide: true, guard: true, sub: reviewSub(isNew, f),
    titleExtra: isNew ? null : favButton(!!f.favorite, async (nv) => { await act(() => api("POST", `/api/foods/${f.id}/favorite`, { value: nv })); f.favorite = nv ? 1 : 0; }, "Quitar de favoritos", "Favorito: sale antes al buscar") });
  if (opt.off) applyOff(opt.off);
  applyLock();
  if (isNew) setTimeout(() => name.focus(), 40);
}

// Elegir cómo traer un producto de Open Food Facts: cámara o código/enlace escrito
// Si ese código ya es de un producto tuyo, lo dice antes de seguir (para no tenerlo dos veces): abrir el tuyo o crear otro igualmente.
// `selfId`: el producto que se está completando (ese no cuenta).
function offChooser(onFound, big, onManual, selfId) {
  const inp = h("input", { class: "input", placeholder: "Código de barras o enlace de Open Food Facts", inputMode: "text" });
  const note = h("div", { class: "note hidden" });
  const dup = h("div", { class: "off-dup hidden" });
  const find = async (q) => {
    q = (q || inp.value).trim(); if (!q) { inp.focus(); return; }
    note.className = "note"; note.textContent = "Buscando en Open Food Facts…"; dup.classList.add("hidden");
    try {
      const o = await api("GET", "/api/off?q=" + encodeURIComponent(q));
      const mine = (o.existing || []).filter((x) => x.id !== selfId);
      if (!mine.length) { if (o.missing) throw new Error("Ese código no está en Open Food Facts (" + o.code + ")"); return onFound(o); }
      note.className = "note hidden";
      const foodOf = (id) => (S.catalog && S.catalog.foods || []).find((f) => f.id === id) || {};
      const close = () => { const top = SHEET_STACK[SHEET_STACK.length - 1]; if (top) top.close(); };
      // Ya está en tu biblioteca: un aviso aparte con el producto (abrirlo o cerrar); no se crea otro igual
      const ds = sheet(mine.length === 1 ? "Ya tienes este producto" : `Ya tienes ${mine.length} productos con este código`,
        h("div", { class: "list" }, mine.map((x) => { const fo = foodOf(x.id);
          return h("div", { class: "item b", onclick: () => { ds.close(); close(); foodEditor(fo.id ? fo : null); } }, withSeal(mono(x.name, fo.category, fo.image), fo),
            h("div", { class: "it-m" }, h("div", { class: "nm" }, h("span", { class: "ell" }, dname(fo.id ? fo : x)), lblMark(fo)), h("div", { class: "sub" }, fo.id ? foodSub(fo) : "")),
            h("span", { class: "chev" }, icon("right"))); })),
        [h("span", { class: "grow" }), h("button", { class: "btn", onclick: () => ds.close() }, "Cerrar")], { center: true, key: "off-dup" });
    } catch (e) { note.className = "note warn"; note.textContent = e.message + (onManual ? "." : "."); }
  };
  inp.addEventListener("keydown", (e) => { if (e.key === "Enter") find(); });
  return h("div", { class: "offc" + (big ? " big" : "") },
    h("button", { type: "button", class: "offc-cam", onclick: () => scanBarcode((c) => { inp.value = c; find(c); }) },
      h("span", { class: "offc-i" }, icon("camera")), h("b", null, "Escanear con la cámara"), h("span", null, "Apunta al código de barras del envase")),
    h("button", { type: "button", class: "offc-photo", onclick: () => scanPhoto((c) => { inp.value = c; find(c); }) }, icon("image"), "O desde una foto del código"),
    h("div", { class: "offc-or" }, h("span", null, "o")),
    h("div", { class: "offc-man" }, h("label", { class: "f" }, "Escribe el código o pega el enlace"),
      h("div", { class: "off-row" }, h("span", { class: "off-ic" }, icon("barcode")), inp, h("button", { type: "button", class: "btn primary", onclick: () => find() }, "Buscar"))),
    note, dup);
}
// Leer el código de una foto (de la galería o hecha en el momento)
function scanPhoto(onCode) {
  const fin = h("input", { type: "file", accept: "image/*", class: "hidden" });
  fin.addEventListener("change", async () => {
    const file = fin.files[0]; fin.remove(); if (!file) return;
    toast("Buscando el código en la foto…");
    try {
      let code = null;
      if ("BarcodeDetector" in window) {
        const bmp = await createImageBitmap(file);
        const r = await new BarcodeDetector({ formats: ["ean_13", "ean_8", "upc_a", "upc_e"] }).detect(bmp);
        code = r.length ? r[0].rawValue : null;
      }
      if (!code) {
        const ZX = await loadZxing(), url = await new Promise((ok, ko) => { const rd = new FileReader(); rd.onload = () => ok(rd.result); rd.onerror = ko; rd.readAsDataURL(file); });
        try { code = (await new ZX.BrowserMultiFormatReader().decodeFromImageUrl(url)).getText(); } catch (e) { code = null; }
      }
      if (!code) return toast("No encuentro ningún código en la foto: que salga entero, recto y nítido", { error: true });
      scanBeeper()(); onCode(code);
    } catch (e) { toast("No se pudo leer la foto", { error: true }); }
  });
  document.body.append(fin); fin.click();
}
let ZX_LOAD = null;
const loadZxing = () => ZX_LOAD || (ZX_LOAD = new Promise((ok, ko) => { const s = document.createElement("script"); s.src = "/vendor/zxing.min.js"; s.onload = () => ok(window.ZXing); s.onerror = () => { ZX_LOAD = null; ko(new Error("No se pudo cargar el lector")); }; document.head.append(s); }));
// Escáner de códigos de barras con la cámara: nativo (Chrome en Android) o con ZXing (ordenador, iPhone)
// Pitido de lector de caja (y vibración) al leer un código. El audio se prepara al pulsar «Escanear» (los navegadores
// solo dejan sonar si sale de un toque del usuario) y suena cuando se detecta el código.
function scanBeeper() {
  let ctx = null;
  try { ctx = new (window.AudioContext || window.webkitAudioContext)(); ctx.resume && ctx.resume(); } catch (e) { ctx = null; }
  return () => {
    try { navigator.vibrate && navigator.vibrate(60); } catch (e) { /* sin vibración */ }
    if (!ctx) return;
    const o = ctx.createOscillator(), g = ctx.createGain(), t = ctx.currentTime;
    o.type = "square"; o.frequency.value = 2400;
    g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.25, t + 0.01); g.gain.setValueAtTime(0.25, t + 0.12); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.15);
    o.connect(g).connect(ctx.destination); o.start(t); o.stop(t + 0.16);
    setTimeout(() => ctx.close && ctx.close(), 400);
  };
}
// Cámara para códigos: algo de zoom (los códigos son pequeños y así no hay que acercar tanto el móvil, que desenfoca) y enfoque continuo
const SCAN_VIDEO = { facingMode: "environment", width: { ideal: 1920 }, height: { ideal: 1080 } };
async function tuneScanTrack(stream) {
  const tr = stream && stream.getVideoTracks()[0]; if (!tr || !tr.getCapabilities) return;
  const cap = tr.getCapabilities(), adv = {};
  if (cap.zoom) adv.zoom = Math.min(cap.zoom.max, Math.max(cap.zoom.min, 2));
  if ((cap.focusMode || []).includes("continuous")) adv.focusMode = "continuous";
  if (Object.keys(adv).length) try { await tr.applyConstraints({ advanced: [adv] }); } catch (e) { /* sin ajustes */ }
}
// Acceso directo desde Comida: cámara → si ya lo tienes, su ficha; si no, el producto nuevo relleno con Open Food Facts
function scanNewProduct() {
  scanBarcode(async (c) => {
    try {
      const o = await api("GET", "/api/off?q=" + encodeURIComponent(c));
      const mine = o.existing || [];
      if (mine.length) { const fo = foodById(mine[0].id); return foodEditor(fo && fo.id ? fo : null); }
      if (o.missing) { toast(`El código ${o.code || c} no está en Open Food Facts: rellénalo a mano`); return foodEditor(null, { manual: true }); }
      foodEditor(null, { manual: true, off: o });
    } catch (e) { toast(e.message, { error: true }); }
  });
}
async function scanBarcode(onCode) {
  const beep = scanBeeper();
  const found = (c) => { beep(); onCode(c); };
  if (!("BarcodeDetector" in window)) return scanZxing(found);
  let stream = null, stop = false;
  const video = h("video", { class: "scan-v", playsInline: true, muted: true, autoplay: true });
  const msg = h("div", { class: "note" }, "Apunta al código de barras del envase");
  const torch = torchButton(() => stream && stream.getVideoTracks()[0]);
  const sh = sheet("Escanear código", [h("div", { class: "scan-w" }, video, h("i", { class: "scan-line" })), msg], [torch, h("span", { class: "grow" }), h("button", { class: "btn", onclick: () => { sh.close(); scanPhoto(found); } }, icon("image"), "Desde una foto")], { full: true, onClose: () => { stop = true; if (stream) stream.getTracks().forEach((t) => t.stop()); } });
  try {
    stream = await navigator.mediaDevices.getUserMedia({ video: SCAN_VIDEO });
    video.srcObject = stream; await video.play(); tuneScanTrack(stream); torch.refresh();
    const det = new BarcodeDetector({ formats: ["ean_13", "ean_8", "upc_a", "upc_e"] });
    const tick = async () => {
      if (stop) return;
      try { const r = await det.detect(video); if (r.length) { const c = r[0].rawValue; sh.close(); found(c); return; } } catch (e) { /* sigue */ }
      setTimeout(tick, 200);
    };
    tick();
  } catch (e) { msg.className = "note warn"; msg.textContent = "No se puede usar la cámara: escribe el código o pega el enlace."; }
}
async function scanZxing(onCode) {
  let reader = null;
  const video = h("video", { class: "scan-v", playsInline: true, muted: true, autoplay: true });
  const msg = h("div", { class: "note" }, "Apunta al código de barras del envase");
  const torch = torchButton(() => video.srcObject && video.srcObject.getVideoTracks()[0]);
  const sh = sheet("Escanear código", [h("div", { class: "scan-w" }, video, h("i", { class: "scan-line" })), msg], [torch, h("span", { class: "grow" }), h("button", { class: "btn", onclick: () => { sh.close(); scanPhoto(onCode); } }, icon("image"), "Desde una foto")], { full: true, onClose: () => { if (reader) reader.reset(); } });
  try {
    const ZX = await loadZxing();
    reader = new ZX.BrowserMultiFormatReader();
    await reader.decodeFromConstraints({ video: SCAN_VIDEO }, video, (res) => { if (res) { const c = res.getText(); reader.reset(); sh.close(); onCode(c); } });
    tuneScanTrack(video.srcObject); setTimeout(() => torch.refresh(), 600);
  } catch (e) { msg.className = "note warn"; msg.textContent = "No se puede usar la cámara: escribe el código o pega el enlace."; }
}

// Guardar: un solo toque (mientras guarda queda desactivado; así no se crea dos veces lo mismo)
// Botón de guardar: mientras guarda, gira y no deja cerrar la ficha
function busyBtn(b, fn, label = "Guardando") {
  return async (...a) => {
    if (b.disabled) return; const txt = [...b.childNodes];
    b.disabled = true; b.classList.add("busy"); b.replaceChildren(h("i", { class: "spin" }), label); SAVING++;
    try { return await fn(...a); } finally { SAVING--; if (b.isConnected) { b.disabled = false; b.classList.remove("busy"); b.replaceChildren(...txt); } }
  };
}
// Foto de Open Food Facts: el servidor la descarga por su cuenta; al rato se recarga el catálogo para que aparezca
function offPhotoBg(id, url) {
  (S.photoPending = S.photoPending || new Set()).add(id);
  api("POST", `/api/foods/${id}/image-url`, { url, image_source: url, background: true }).catch(() => { S.photoPending.delete(id); });
  // se mira cada 1,5 s si ya está (como mucho 30 s; si no llega, vuelven las iniciales)
  let n = 0;
  const tick = async () => {
    try { await loadCatalog(); render(); } catch (e) { /* sin conexión: se reintenta */ }
    if (S.photoPending.has(id) && ++n < 20) setTimeout(tick, 1500);
    else if (S.photoPending.delete(id)) { await loadCatalog().catch(() => {}); render(); }
  };
  setTimeout(tick, 1200);
}
function saveButtons(isNew, item, save, getSheet) {
  // Un producto que ya existe y abres solo para mirarlo: «Aceptar» (cierra); en cuanto cambias algo, «Guardar»
  const b = h("button", { class: "btn primary lg" }, isNew || !getSheet ? "Guardar" : "Aceptar");
  b.onclick = busyBtn(b, () => { const sh = getSheet && getSheet(); if (!isNew && sh && !sh.isDirty()) { sh.close(); return; } return save(true); });
  if (!isNew && getSheet) setTimeout(() => { const sh = getSheet(); if (sh) sh.onDirty(() => { b.textContent = "Guardar"; }); }, 0);
  return [b];
}
function reviewSub(isNew, item) {
  return null;  // la fuente está en «Más» (y el candado de Open Food Facts en los valores)
}

function confirmDel(ev, fn) {
  const b = ev.currentTarget;
  if (b.dataset.armed) return fn();
  b.dataset.armed = "1"; b.textContent = "¿Seguro? Pulsa otra vez";
  setTimeout(() => { if (b.isConnected) { delete b.dataset.armed; b.textContent = "Eliminar"; } }, 3500);
}

// Buscador de alimentos en su propia ficha (añadir ingrediente, reemplazar un producto…)
function foodPicker(title, onPick, excludeId) {
  const q = h("input", { class: "input lg", placeholder: "Buscar", type: "search" }), res = h("div", { class: "list pick-list" });
  const drawRes = () => {
    const t = norm(q.value.trim());
    const L = S.catalog.foods.filter((f) => !f.deleted && f.id !== excludeId && (!t || norm(f.name + " " + (f.brand || "")).includes(t)))
      .sort((a, b) => (b.favorite || 0) - (a.favorite || 0) || (b.uses_60d || 0) - (a.uses_60d || 0) || a.name.localeCompare(b.name)).slice(0, 60);
    res.replaceChildren(...(L.length ? L.map((f) => h("div", { class: "item b", onclick: () => { ps.close(); onPick(f); } }, withSeal(mono(f.name, f.kind === "receta" ? "receta" : f.category, f.image), f),
      h("div", { class: "it-m" }, h("div", { class: "nm" }, h("span", { class: "ell" }, dname(f)), lblMark(f)), h("div", { class: "sub" }, foodSub(f))))) : [h("div", { class: "muted", style: { padding: "18px 0", textAlign: "center" } }, "Sin resultados")]));
  };
  q.addEventListener("input", drawRes);
  const ps = sheet(title, [h("div", { class: "search lg" }, icon("search"), q), res], null, { full: true, key: "picker" });
  drawRes(); setTimeout(() => q.focus(), 60);
}
// Eliminar un producto: antes, dónde se usa; se puede reemplazar por otro (lo apuntado, las comidas habituales y las recetas pasan al otro)
async function deleteFoodSheet(f, after) {
  let u; try { u = await api("GET", `/api/foods/${f.id}/usage`); } catch (e) { return toast(e.message, { error: true }); }
  const used = u.entries || u.templates.length || u.recipes.length;
  const del = async () => { await act(() => api("POST", `/api/foods/${f.id}/deleted`, { value: true }), "Eliminado"); ds.close(); after && after(); };
  const replace = () => foodPicker("Reemplazar por", async (g) => {
    const r = await act(() => api("POST", `/api/foods/${f.id}/replace`, { by: g.id }));
    if (r) toast(r.skipped ? `Reemplazado en ${r.moved} entradas; ${r.skipped} sin peso conocido se quedan como estaban` : `Reemplazado por ${dname(g)}`);
    ds.close(); after && after();
  }, f.id);
  const li = (l, v_) => v_ ? h("div", { class: "ei-r" }, h("span", null, l), h("b", null, v_)) : null;
  const ds = sheet("Eliminar " + dname(f), [
    used ? h("div", { class: "ei-l" },
      li("Apuntado", u.entries ? `${u.entries} ${u.entries === 1 ? "vez" : "veces"} · ${u.days === 1 ? dateLabel(u.first, { day: "numeric", month: "short" }) : `del ${dateLabel(u.first, { day: "numeric", month: "short" })} al ${dateLabel(u.last, { day: "numeric", month: "short" })}`}` : null),
      li("Recetas", [...u.templates, ...u.recipes].join(", "))) : h("div", { class: "muted" }, "No se usa en ningún sitio."),
    used ? h("div", { class: "faint sm", style: { marginTop: "10px" } }, "Al reemplazarlo, todo pasa al otro producto con la misma cantidad.") : null],
    [h("button", { class: "btn ghost danger", onclick: del }, used ? "Eliminar igualmente" : "Eliminar"), h("span", { class: "grow" }),
      used ? h("button", { class: "btn primary", onclick: replace }, icon("swap"), "Reemplazar por…") : null], { center: true, key: "del-food" });
}
function itemsEditor(items, excludeId, onChange, opts = {}) {
  // items: [{food_id, unit_key, quantity}]
  const wrap = h("div"), list = h("div"), totalEl = h("div", { class: "preview" });
  const draw = () => {
    list.replaceChildren(...items.map((it, i) => {
      const f = foodById(it.food_id) || { name: "?", units: [] };
      const q = numIn(it.quantity, "");
      q.addEventListener("input", () => { it.quantity = parseNum(q.value); drawTotal(); });
      const uLbl = (x) => x.key === "g" ? "gramos" : x.key === "ml" ? "mililitros" : x.label.replace(/^1\s+/, "");
      const u = h("select", { class: opts.photos ? "ing-u" : "input" }, (f.units || []).filter((x) => x.key !== "x").map((x) => h("option", { value: x.key, selected: x.key === it.unit_key }, uLbl(x))));
      u.addEventListener("change", () => { it.unit_key = u.value; drawTotal(); });
      const x = h("button", { type: "button", class: "icon-btn ing-x", "aria-label": "Quitar", onclick: () => { items.splice(i, 1); draw(); } }, icon("x"));
      if (opts.photos) return h("div", { class: "ing2" }, mono(f.name, f.category, f.image), h("div", { class: "ing-m" }, h("div", { class: "nm", title: f.name }, dname(f)), u), q, x);
      return h("div", { class: "ing" }, h("div", { class: "nm", title: f.name }, f.name), q, u, x);
    }));
    drawTotal();
  };
  const totals = () => sumN(items.map((it) => { const f = foodById(it.food_id); const u = f && (f.units || []).find((x) => x.key === it.unit_key); return u && it.quantity > 0 ? scaleN(u.per, it.quantity) : { kcal: null, protein_g: null, carbs_g: null, fat_g: null }; }));
  const drawTotal = () => { const n = totals(); onChange && onChange(n); totalEl.replaceChildren(...[["kcal", "kcal total"], ["protein_g", "Proteína"], ["carbs_g", "Carbohidr."], ["fat_g", "Grasas"]].map(([k, l]) => h("div", null, h("div", { class: "v num" }, v(n, k)), h("div", { class: "l" }, l)))); };
  // Añadir: un botón que abre un buscador en su propia ficha (como al añadir comida)
  const add = (f) => {
    const u = (f.units || []).find((x) => x.key === "g" || x.key === "ml") || (f.units || [])[0];
    if (!u) return toast("Ese alimento no tiene unidades", { error: true });
    const du = typeof defUnit === "function" ? defUnit(f) : null, uu = du && (f.units || []).find((x) => x.key === du.key) ? du : u;
    items.push({ food_id: f.id, unit_key: uu.key, quantity: ["g", "ml"].includes(uu.key) ? 100 : 1 }); draw();
  };
  const pick = () => foodPicker(opts.addLabel || "Añadir ingrediente", add, excludeId);
  const addBtn = h("button", { type: "button", class: "add-row ie-add", onclick: pick }, icon("plus"), opts.addLabel || "Añadir ingrediente");
  wrap.append(...[list, addBtn, opts.totalsApart ? null : totalEl].filter(Boolean));
  draw();
  return { el: wrap, totals, totalEl };
}

function recipeEditor(r) {
  const isNew = !r;
  r = r || { name: "", recipe_servings: 1, recipe_cooked_weight_g: null, items: [], notes: "" };
  const items = (r.items || []).map((it) => ({ food_id: it.food_id, unit_key: it.unit_key, quantity: it.quantity }));
  const name = h("input", { class: "input", value: r.name, placeholder: "Ej.: Arroz con soja texturizada" });
  const serv = numIn(r.recipe_servings, "1"), cooked = numIn(r.recipe_cooked_weight_g, "opcional");
  const perEl = h("div", { class: "note" });
  const notes = h("textarea", { class: "input", rows: 2, placeholder: "Elaboración, aceite usado, etc." }, r.notes || "");
  const drawPer = (n) => { const s = parseNum(serv.value) || 1; perEl.textContent = `Por ración (1/${fmt(s, 2)}): ${v(scaleN(n, 1 / s), "kcal")} kcal · P ${v(scaleN(n, 1 / s), "protein_g", 1)} · C ${v(scaleN(n, 1 / s), "carbs_g", 1)} · G ${v(scaleN(n, 1 / s), "fat_g", 1)}`; };
  const ed = itemsEditor(items, r.id, drawPer);
  serv.addEventListener("input", () => drawPer(ed.totals()));
  const body = [
    h("div", { class: "grid3" }, h("div", { style: { gridColumn: "span 1" } }, h("label", { class: "f" }, "Nombre"), name), h("div", null, h("label", { class: "f" }, "Raciones que salen"), serv), h("div", null, h("label", { class: "f" }, "Peso cocinado total (g)"), cooked)),
    h("div", { class: "sec-t" }, "Ingredientes (en crudo/seco, tal como los pesas)"), ed.el, perEl,
    h("div", { style: { marginTop: "10px" } }, h("label", { class: "f" }, "Notas"), notes)];
  const save = async (accept) => {
    if (!items.length) return toast("Añade al menos un ingrediente", { error: true });
    if (items.some((i) => !(i.quantity > 0))) return toast("Cantidad no válida", { error: true });
    const s = parseNum(serv.value), cw = parseNum(cooked.value);
    if (Number.isNaN(s) || Number.isNaN(cw)) return toast("Número no válido", { error: true });
    const data = { name: name.value.trim(), recipe_servings: s || 1, recipe_cooked_weight_g: cw, items, notes: notes.value.trim() || null, ...(accept === true ? { reviewed: true } : {}) };
    if (isNew) await act(() => api("POST", "/api/recipes", data), "Receta creada");
    else await act(() => api("PUT", "/api/foods/" + r.id, { ...data, apply_open_days: true }), "Receta guardada");
    sh.close();
  };
  const sh = sheet(isNew ? "Nueva receta" : r.name, body, [
    !isNew ? h("button", { class: "btn ghost danger", onclick: (e) => confirmDel(e, () => act(() => api("POST", `/api/foods/${r.id}/deleted`, { value: true }), "Receta eliminada").then(sh.close)) }, "Eliminar") : null,
    h("span", { class: "grow" }), ...saveButtons(isNew, r, save)], { wide: true, guard: true, sub: reviewSub(isNew, r) });
  if (isNew) setTimeout(() => name.focus(), 40);
}

function templateEditor(t) {
  const isNew = !t;
  t = t || { name: "", meal: null, items: [], servings: null };
  const items = (t.items || []).map((it) => ({ food_id: it.food_id, unit_key: it.unit_key, quantity: it.quantity }));
  const name = h("input", { class: "input ed-name", value: t.name, placeholder: "Nombre" });
  const meal = h("select", { class: "input" }, h("option", { value: "" }, "—"), MEALS.map(([k, l]) => h("option", { value: k, selected: k === t.meal }, l)));
  // Arriba lo que suma la receta entera (kcal y cada macro con su color); las raciones, en su sitio, con lo que es cada una
  const sumEl = h("div", { class: "rsum2" }), perEl = h("span", { class: "faint rs-per" });
  const serv = numIn(t.servings > 1 ? t.servings : null, "1");
  const cooked = numIn(t.cooked_g || null, "—");
  const drawSum = (n) => {  // lo mismo que al añadir: kcal grandes y las tres casillas de macros
    const k = parseNum(serv.value) > 1 ? parseNum(serv.value) : 1;
    sumEl.replaceChildren(kcalBig(n || {}, k > 1 ? h("span", { class: "faint" }, "en total") : null), macroTiles(n || {}));
    perEl.textContent = k > 1 && n ? `${v(scaleN(n, 1 / k), "kcal")} kcal cada una` : "";
  };
  const ed = itemsEditor(items, null, drawSum, { totalsApart: true, addLabel: "Añadir alimento", photos: true });
  serv.addEventListener("input", () => drawSum(ed.totals()));
  const tph = photoField({
    name: () => name.value || t.name, cat: () => "habitual", src: () => t.image,
    fallback: () => items.map((it) => (foodById(it.food_id) || {}).image).filter((x) => x && x !== PH_LOADING),
    blocked: () => isNew ? "Guarda primero la receta" : null,
    save: async (url) => { const r = await api("POST", `/api/templates/${t.id}/image`, { data_url: url }); t.image = r.image; t.image_source = null; loadCatalog().then(render).catch(() => {}); },
    remove: async () => { await act(() => api("PUT", "/api/templates/" + t.id, { image: null })); t.image = null; await loadCatalog(); },
  });
  drawSum(ed.totals());
  const body = [edHead(name, tph.el), sumEl,
    h("div", { class: "rs-serv" }, h("div", { class: "grow" }, h("b", null, "Peso al terminar"), h("small", { class: "faint rs-per2" }, "Opcional: toda la receta ya hecha. Sirve para apuntar en gramos lo que te sirves.")), h("label", { class: "rs-g" }, cooked, h("span", null, "g"))),
    h("div", { class: "mx-h mx-h2" }, h("b", null, "Alimentos")), ed.el,
    h("details", { class: "fe-more" }, h("summary", null, "Más"), field("Comida por defecto", meal))];
  const save = async (accept) => {
    if (!items.length) return toast("Añade al menos un alimento", { error: true });
    if (items.some((i) => !(i.quantity > 0))) return toast("Cantidad no válida", { error: true });
    const k = parseNum(serv.value); if (Number.isNaN(k) || k <= 0) return toast("Raciones no válidas", { error: true });
    const cg = parseNum(cooked.value);
    const data = { name: name.value.trim(), meal: meal.value || null, servings: k || 1, cooked_g: cg > 0 ? cg : null, items, ...(accept === true ? { reviewed: 1 } : {}) };
    if (isNew) await act(() => api("POST", "/api/templates", data), "Receta creada");
    else await act(() => api("PUT", "/api/templates/" + t.id, data), "Guardada");
    sh.close();
  };
  const sh = sheet(isNew ? "Nueva receta" : t.name, body, [
    !isNew ? h("button", { class: "btn ghost danger", onclick: (e) => confirmDel(e, () => act(() => api("PUT", "/api/templates/" + t.id, { deleted: 1 }), "Eliminada").then(sh.close)) }, "Eliminar") : null,
    h("span", { class: "grow" }), ...saveButtons(isNew, t, save)], { wide: true, guard: true, sub: reviewSub(isNew, t),
    titleExtra: isNew ? null : favButton(!!t.favorite, async (nv) => { await act(() => api("PUT", "/api/templates/" + t.id, { favorite: nv ? 1 : 0 })); t.favorite = nv ? 1 : 0; await loadCatalog(); }, "Quitar de favoritas", "Favorita: sale antes al añadir comida") });
  if (isNew) setTimeout(() => name.focus(), 40);
}


function resizeImage(file, max) {
  return new Promise((resolve, reject) => {
    // Se lee como data: (la CSP no deja cargar blob:, que era por lo que fallaba siempre)
    const img = new Image(), rd = new FileReader();
    img.onload = () => {
      const k = Math.min(1, max / Math.max(img.width, img.height));
      const c = document.createElement("canvas"); c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
      c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
      resolve(c.toDataURL("image/jpeg", 0.85));
    };
    img.onerror = () => reject(new Error(/hei[cf]/i.test(file.type || file.name) ? "Formato HEIC no admitido: usa JPG o PNG" : "Imagen no válida"));
    rd.onload = () => { img.src = rd.result; }; rd.onerror = () => reject(new Error("No se pudo leer la imagen"));
    rd.readAsDataURL(file);
  });
}

// ---------------------------------------------------------------- báscula
const BODY_ROWS = [["weight_kg", "Peso", "kg", 2], ["fat_pct", "Grasa", "%", 2], ["fat_kg", "Grasa", "kg", 1], ["muscle_kg", "Masa muscular", "kg", 1],
  ["skeletal_muscle_kg", "Músculo esquelético", "kg", 1], ["lean_kg", "Peso sin grasa", "kg", 1], ["water_pct", "Agua", "%", 1], ["protein_pct", "Proteína", "%", 1],
  ["bone_kg", "Hueso", "kg", 1], ["visceral_fat", "Grasa visceral", "", 1], ["bmr_kcal", "BMR báscula", "kcal", 0], ["bmi", "IMC", "", 1]];
// Medidas de la báscula: siempre las mismas y en el mismo orden (lo que no da la báscula sale «—»). Con `ref`, el cambio en ~1 mes.
const BODY_TILES = [["fat_pct", "Grasa", "%", 1], ["muscle_kg", "Masa muscular", "kg", 1], ["water_pct", "Agua", "%", 1], ["visceral_fat", "Grasa visceral", "", 0], ["bone_kg", "Hueso", "kg", 1], ["bmi", "IMC", "", 1]];
// Masa muscular como la calcula Xiaomi: peso − grasa − hueso (si la báscula no la manda)
function muscleOf(b) {
  if (b.muscle_kg != null) return b.muscle_kg;
  const fat = b.fat_kg != null ? b.fat_kg : b.fat_pct != null && b.weight_kg != null ? b.weight_kg * b.fat_pct / 100 : null;
  return b.weight_kg != null && fat != null && b.bone_kg != null ? Math.round((b.weight_kg - fat - b.bone_kg) * 10) / 10 : null;
}
const bodyVal = (b, k) => k === "muscle_kg" ? muscleOf(b) : b[k];
function bodyTiles(b, ref, withWeight) {
  // Solo lo que hay (cada báscula y cada app manda cosas distintas); sin masa muscular, la masa magra
  let rows = withWeight ? [["weight_kg", "Peso", "kg", 2], ...BODY_TILES] : BODY_TILES;
  if (bodyVal(b, "muscle_kg") == null) rows = rows.map((r) => r[0] === "muscle_kg" ? ["lean_kg", "Masa magra", "kg", 1] : r);
  rows = rows.filter(([k]) => bodyVal(b, k) != null);
  return rows.map(([k, l, u, nd]) => {
    const v = bodyVal(b, k), rv = ref ? bodyVal(ref, k) : null, d = v != null && rv != null ? v - rv : null;
    const why = k === "muscle_kg" && b.muscle_kg == null && v != null ? "Calculada como Xiaomi: peso − grasa − hueso"
      : k === "visceral_fat" && v == null ? "Necesita la impedancia de la báscula: llegará cuando la app la lea directamente" : null;
    return tip(h("div", { class: "btile tap", onclick: () => bodyMetricSheet(k, b, d) }, h("span", null, l),
      v == null ? h("b", { class: "num none" }, "—") : h("b", { class: "num" }, fmt(v, nd), u ? h("small", null, " " + u) : null,
        k === "fat_pct" && b.fat_kg != null ? h("small", { class: "sec" }, " · " + fmt(b.fat_kg, 1) + " kg") : null),
      d != null ? h("em", { class: "num" }, signed(d, nd) + " en ~1 mes") : null), why);
  });
}
// Ficha de cada dato de la báscula (como las del sueño): tu valor sobre una escala con fuente, qué es y qué lo mueve.
// Rangos: IMC de la OMS; grasa por edad y sexo de Gallagher et al. (2000); visceral y agua, los de Tanita (quien creó esas escalas).
const GALLAGHER = { H: [[39, 8, 20, 25], [59, 11, 22, 28], [200, 13, 25, 30]], M: [[39, 21, 33, 39], [59, 23, 34, 40], [200, 24, 36, 42]] };
function bodyScale(k, P) {
  const sx = P.sexo === "M" ? "M" : "H", age = P.edad || 30;
  if (k === "weight_kg" && P.altura) { const m2 = (P.altura / 100) ** 2, kg = (x) => Math.round(x * m2 * 10) / 10, f = (x) => fmt(kg(x), 0);
    return { R: [[0, kg(18.5) - 0.01], [kg(18.5), kg(25) - 0.01], [kg(25), kg(30) - 0.01], [kg(30), 999]], L: [["low", "Bajo", `< ${f(18.5)} kg`], ["ok", "Normal", `${f(18.5)}–${f(25)} kg`], ["mid", "Sobrepeso", `${f(25)}–${f(30)} kg`], ["low", "Obesidad", `≥ ${f(30)} kg`]],
      who: `para tu altura (${fmt(P.altura / 100, 2)} m)`, best: "Lo sano: Normal.", src: "Organización Mundial de la Salud (OMS): el IMC de cada tramo pasado a kilos con tu altura." }; }
  if (k === "bmi") return { R: [[0, 18.49], [18.5, 24.99], [25, 29.99], [30, 99]], L: [["low", "Bajo", "menos de 18,5"], ["ok", "Normal", "18,5–25"], ["mid", "Sobrepeso", "25–30"], ["low", "Obesidad", "30 o más"]], best: "Lo sano: Normal.",
    src: "Organización Mundial de la Salud (OMS), clasificación del IMC en adultos." };
  if (k === "fat_pct") { const [, a, b, c] = GALLAGHER[sx].find((r) => age <= r[0]);
    return { R: [[0, a - 0.01], [a, b - 0.01], [b, c - 0.01], [c, 99]], L: [["mid", "Baja", `menos de ${a} %`], ["ok", "Saludable", `${a}–${b} %`], ["mid", "Alta", `${b}–${c} %`], ["low", "Muy alta", `${c} % o más`]], best: "Lo sano: Saludable. Más alta, peor.",
      who: `${sx === "M" ? "mujeres" : "hombres"} de ${age < 40 ? "20 a 39" : age < 60 ? "40 a 59" : "60 a 79"} años`,
      src: "Gallagher et al., «Healthy percentage body fat ranges», American Journal of Clinical Nutrition, 2000." }; }
  if (k === "visceral_fat") return { R: [[0, 12], [13, 59]], L: [["ok", "Saludable", "1–12"], ["low", "Alta", "13 o más"]], best: "Más baja, mejor.",
    src: "Tanita, «Visceral fat rating» (escala de 1 a 59 que usan la mayoría de básculas)." };
  if (k === "water_pct") { const [a, b] = sx === "M" ? [45, 60] : [50, 65];
    return { R: [[0, a - 0.01], [a, b], [b + 0.01, 99]], L: [["mid", "Baja", `menos de ${a} %`], ["ok", "Normal", `${a}–${b} %`], ["mid", "Alta", `más de ${b} %`]], best: "Lo bueno: Normal.",
      who: sx === "M" ? "mujeres" : "hombres", src: "Tanita, rangos de agua corporal en adultos." }; }
  return null;
}
const BODY_TXT = {
  weight_kg: ["Los tramos del IMC pasados a kilos con tu altura. No distingue músculo de grasa: con mucho músculo puedes salir en «Sobrepeso» sin que te sobre grasa.", "Para ver cómo vas, mejor la media de 7 días que un pesaje suelto."],
  bmi: ["Peso entre la altura al cuadrado. No distingue músculo de grasa: con mucho músculo sale alto sin que sobre grasa, así que mírala junto a la grasa.", "Baja o sube con el peso; nada más."],
  fat_pct: ["Qué parte de tu peso es grasa. La báscula la estima con una corriente débil que depende del agua: compárala siempre en las mismas condiciones (en ayunas, antes de entrenar).", "Baja con déficit calórico y fuerza; sube con superávit. Deshidratado sale más alta de lo que es."],
  visceral_fat: ["La grasa de dentro del abdomen, alrededor de los órganos. Es la que más se relaciona con el riesgo cardiovascular y metabólico.", "Es de la primera que se va al perder grasa; el alcohol y el sedentarismo la suben."],
  water_pct: ["Qué parte de tu peso es agua. Varía bastante de un día a otro (lo que bebes, la sal, los hidratos, el entreno).", "Más músculo suele traer más agua; más grasa, menos porcentaje."],
  muscle_kg: ["Todo lo que no es grasa ni hueso (músculo y el agua que lleva). La báscula la estima: no hay un rango de referencia fiable, lo útil es su tendencia.", "Sube con entreno de fuerza y proteína suficiente; en un déficit grande puede bajar."],
  lean_kg: ["Tu peso sin la grasa. No hay un rango de referencia fiable: lo útil es su tendencia.", "Sube con entreno de fuerza; en un déficit grande puede bajar."],
  bone_kg: ["Minerales del hueso, estimados por la báscula a partir de tu peso y masa magra. Casi no cambia: no sirve para seguir nada.", null],
};
async function bodyMetricSheet(k, b, d) {
  const row = BODY_ALL.find((r) => r[0] === k) || [k, k, "", 1], [, name, u, nd] = row, v = bodyVal(b, k);
  let P = {};
  try { const st = (await api("GET", "/api/settings")).settings || {}; P = { sexo: st.sexo, altura: parseFloat(st.altura_cm) || null, edad: st.fecha_nacimiento ? Math.floor((Date.now() - new Date(st.fecha_nacimiento)) / 31557600000) : null }; } catch (_) { }
  const sc = bodyScale(k, P), i = sc && v != null ? sc.R.findIndex(([a, z]) => v <= z) : -1, lv = sc && i >= 0 ? sc.L[i] : null;
  const txt = BODY_TXT[k] || [];
  sheet(name + (u === "%" && k !== "water_pct" && k !== "fat_pct" ? " (%)" : ""), [
    h("div", { class: "slm-hero" }, h("b", { class: "num" }, v == null ? "—" : fmt(v, nd) + (u ? " " + u : "")), lv ? h("span", { class: "slb " + lv[0] }, lv[1]) : null,
      d != null ? h("span", { class: "faint num" }, signed(d, nd) + " en ~1 mes") : null),
    sc ? h("div", { class: "hrb-st" }, "Rangos" + (sc.who ? " · " + sc.who : "")) : null,
    sc ? lvBlock(sc.L, lv && lv[1], lvPos(sc.R, v), fmt(v, nd) + (u === "%" ? " %" : ""), sc.best) : null,
    txt[0] ? h("p", { class: "slm-p" }, txt[0]) : null,
    txt[1] ? h("p", { class: "slm-p faint" }, txt[1]) : null,
    sc ? h("p", { class: "slm-src" }, "Fuente: " + sc.src) : null,
    h("p", { class: "slm-src" }, dateLabel(b.date, { weekday: "short", day: "numeric", month: "short" }) + (b.time ? " · " + b.time : ""))], null, { key: "slm" });
}
// Todos los datos de una medición de la báscula
const BODY_ALL = [["weight_kg", "Peso", "kg", 2], ["bmi", "IMC", "", 1], ["fat_pct", "Grasa", "%", 1], ["fat_kg", "Grasa", "kg", 1], ["muscle_kg", "Masa muscular", "kg", 1],
  ["muscle_pct", "Masa muscular", "%", 1], ["skeletal_muscle_kg", "Músculo esquelético", "kg", 1], ["lean_kg", "Masa magra", "kg", 1], ["water_pct", "Agua", "%", 1],
  ["water_kg", "Agua", "kg", 1], ["protein_pct", "Proteína", "%", 1], ["protein_kg", "Proteína", "kg", 1], ["bone_kg", "Hueso", "kg", 2], ["bone_pct", "Hueso", "%", 1],
  ["visceral_fat", "Grasa visceral", "", 0], ["bmr_kcal", "Metabolismo basal", "kcal", 0], ["body_age", "Edad corporal", "años", 0], ["whr", "Cintura-cadera", "", 2],
  ["heart_rate", "Pulso", "ppm", 0], ["body_score", "Puntuación", "", 0]];
function bodyDetailSheet(b) {
  const calc = { bmi: b.bmi_calc, lean_kg: b.lean_calc };
  const rows = BODY_ALL.filter(([k]) => bodyVal(b, k) != null).map(([k, l, u, nd]) => h("div", { class: "ei-r" }, h("span", null, l + (calc[k] || (k === "muscle_kg" && b.muscle_kg == null) ? " (calculado)" : "")),
    h("b", { class: "num" }, fmt(bodyVal(b, k), nd) + (u ? " " + u : ""))));
  sheet("Medición", [h("div", { class: "ei-l" }, rows), b.notes ? h("div", { class: "ei-note" }, b.notes) : null,
    h("div", { class: "faint sm", style: { marginTop: "10px" } }, { movil: "Llegó de la báscula", xiaomi: "De una captura de la báscula" }[b.source] || "Apuntado a mano")], null,
    { center: true, sub: dateLabel(b.date, { weekday: "long", day: "numeric", month: "long" }) + (b.time ? " · " + b.time : ""), key: "medicion" });
}
// Peso del día de cada fecha: el pesaje (el más temprano) que coincide con el peso guardado en el día
function mainWeighing(list, dayW, date) {
  const w = dayW[date]; if (w == null) return null;
  return [...list].filter((b) => b.date === date && b.weight_kg != null && Math.abs(b.weight_kg - w) < 0.05).sort((a, b) => (a.time || "").localeCompare(b.time || ""))[0] || null;
}
const setDayWeight = (b, on) => act(() => api("PUT", "/api/days/" + b.date, on ? { weight_kg: b.weight_kg, weight_time: b.time || null } : { weight_kg: null }),
  on ? "Ahora es el peso del día" : "Ya no cuenta como peso del día");
function bodyPanel(list, weights = []) {
  // Arriba, el último pesaje que cuenta como peso del día (los de después de comer, etc. no)
  const dayW0 = Object.fromEntries(weights.filter((w) => w.weight_kg != null).map((w) => [w.date, w.weight_kg]));
  const latest = list.find((b) => mainWeighing(list, dayW0, b.date) === b) || list[0];
  const ref = latest ? list.find((b) => b.date <= addDays(latest.date, -25)) : null;
  const head = h("div", { class: "row" }, h("h3", { style: { margin: 0 } }, "Báscula"),
    h("span", { class: "grow" }), h("button", { class: "btn sm", style: { whiteSpace: "nowrap" }, onclick: () => bodySheet() }, "+ Medición"));
  if (!latest) return h("div", { class: "card panel" }, head, h("div", { class: "muted", style: { padding: "14px 0 4px" } }, "Sin mediciones."));
  const tiles = bodyTiles(latest, ref, true);
  return h("div", { class: "card panel" }, head,
    h("div", { class: "faint", style: { fontSize: "12.5px", margin: "4px 0 10px" } }, "Última: " + dateLabel(latest.date, { weekday: "short", day: "numeric", month: "short" }) + (latest.time ? " · " + latest.time : "") + (latest.notes ? " · " + latest.notes : "")),
    h("div", { class: "btiles seven" }, tiles),
    list.length > 1 ? histBody(list, weights) : null);
}
// Historial de pesajes: «Peso del día» (los que cuentan para la tendencia) o «Todos»; cada uno se puede marcar como peso del día
function histBody(list, weights) {
  const dayW = Object.fromEntries(weights.filter((w) => w.weight_kg != null).map((w) => [w.date, w.weight_kg]));
  const counts = (b) => mainWeighing(list, dayW, b.date) === b;
  let all = false;
  const tbl = h("div", { class: "tbl-wrap" }), seg = h("div", { class: "seg sm" });
  const draw = () => {
    seg.replaceChildren(...[[false, "Peso del día"], [true, "Todos los pesajes"]].map(([v, l]) => h("button", { class: all === v ? "on" : "", onclick: () => { all = v; draw(); } }, l)));
    const rows = list.filter((b) => all || counts(b));
    tbl.replaceChildren(h("table", { class: "t bhist" }, h("tr", null, h("th", null, "Fecha"), ...["Peso", "Grasa %", "Músculo", "Agua %", "Visceral"].map((x) => h("th", { class: "r" }, x)), h("th", { class: "c" }, "Cuenta"), h("th", null, "")),
      rows.map((b) => { const on = counts(b);
        return h("tr", { class: (on ? "" : "nc") + " click", onclick: (e) => { if (!e.target.closest("button")) bodyDetailSheet(b); } }, h("td", { class: "dtc" }, dateLabel(b.date, { weekday: "short", day: "numeric", month: "short" }), b.time ? h("span", { class: "faint" }, " · " + b.time) : null), ...["weight_kg", "fat_pct", "muscle_kg", "water_pct", "visceral_fat"].map((k) => h("td", { class: "r num" }, bodyVal(b, k) == null ? "—" : fmt(bodyVal(b, k), k === "weight_kg" ? 2 : 1))),
          h("td", { class: "c" }, b.weight_kg == null ? null : tip(h("button", { class: "cnt-btn" + (on ? " on" : ""), onclick: () => setDayWeight(b, !on) }, icon("check")), on ? "Peso del día: cuenta para la media y la tendencia" : "No cuenta para la tendencia")),
          h("td", null, h("button", { class: "icon-btn", title: "Eliminar", onclick: async () => { await act(() => api("DELETE", "/api/body/" + b.id), "Medición eliminada"); } }, icon("x")))); })));
  };
  draw();
  return h("details", { style: { marginTop: "10px" } }, h("summary", null, `Historial (${list.length})`), h("div", { class: "row", style: { margin: "8px 0" } }, seg), tbl);
}
function bodySheet() {
  const ins = {};
  const fld = (k, l) => { ins[k] = numIn(null, ""); return field(l, ins[k]); };
  const date = h("input", { class: "input", type: "date", max: todayISO(), value: todayISO() }), time = h("input", { class: "input", type: "time", value: nowHM() });
  const notes = h("input", { class: "input", placeholder: "Ej.: en ayunas, en ropa interior" });
  const sh = sheet("Nueva medición", [
    h("div", { class: "grid2" }, field("Fecha", date), field("Hora", time)),
    h("div", { class: "grid3 gap-top" }, fld("weight_kg", "Peso (kg)"), fld("fat_pct", "Grasa (%)"), fld("muscle_kg", "Masa muscular (kg)"),
      fld("water_pct", "Agua (%)"), fld("visceral_fat", "Grasa visceral"), fld("bmr_kcal", "BMR (kcal)"),
      fld("skeletal_muscle_kg", "Músculo esquelético (kg)"), fld("bone_kg", "Hueso (kg)"), fld("protein_pct", "Proteína (%)")),
    h("div", { class: "gap-top" }, field("Notas", notes)),
    h("div", { class: "note" }, "El peso se copia al día si aún no tiene peso. El resto de valores son estimaciones de la báscula."),
  ], [h("span", { class: "grow" }), h("button", { class: "btn primary lg", onclick: async () => {
    const body = { date: date.value, time: time.value || null, notes: notes.value || null };
    for (const k in ins) { const n = parseNum(ins[k].value); if (Number.isNaN(n)) return toast("Número no válido", { error: true }); body[k] = n; }
    await act(() => api("POST", "/api/body", body), "Medición guardada"); sh.close();
  } }, "Guardar")], { guard: true });
}

// --------------------------------------------------------------- progreso
function viewProgress() {
  const P = S.progress; if (!P) return h("div");
  if (S.openMore) { const m = S.openMore; S.openMore = null; SR = null;
    setTimeout(() => (m === "pasos" ? stepsMore(P.history, P.steps_goal) : ["peso", "bascula"].includes(m) ? weightMore(P) : m === "comida" ? foodMore(P) : null), 0); }
  const ws = P.weights, measured = ws.filter((w) => w.weight_kg != null);
  const last = measured[measured.length - 1];
  const lastAvg = [...ws].reverse().find((w) => w.avg7 != null);
  const prevAvg = lastAvg ? ws.find((w) => w.date === addDays(lastAvg.date, -7)) : null;
  // Todo del periodo elegido: el peso (media de 7 días al final y cuánto ha cambiado), la media de lo que comes los días apuntados y el gasto real
  const firstAvg = ws.find((w) => w.avg7 != null);
  const dW = lastAvg && firstAvg && firstAvg !== lastAvg ? lastAvg.avg7 - firstAvg.avg7 : null;
  const closedD = P.history.filter((d) => d.entries > 0 && d.status === "cerrado"), logged = closedD.length ? closedD : P.history.filter((d) => d.entries > 0);
  const avgOf = (k) => logged.length ? logged.reduce((a, d) => a + (d[k] || 0), 0) / logged.length : null;
  const avgN = { kcal: avgOf("kcal"), protein_g: avgOf("protein_g"), carbs_g: avgOf("carbs_g"), fat_g: avgOf("fat_g") };
  const cal = P.calibration;
  const kpi = (l, val, s, fn) => h("div", { class: "kpi" + (fn ? " clickable" : ""), onclick: fn || null }, h("div", { class: "l" }, kpiLbl(l), fn ? h("span", { class: "kpi-go" }, "›") : null), h("div", { class: "v num" }, val), h("div", { class: "s" }, s || ""));
  // El periodo, igual que en Entreno: al cambiarlo, lo de debajo se atenúa hasta que carga (si ya estaba en memoria, al momento)
  const R0 = evoR(), go = async (gran, off) => {
    if (PG_BUSY) return; PG_BUSY = true; const w = document.querySelector(".evg"); if (w) w.classList.add("pg-loading");
    try { S.evoGran = gran; S.evoOff = off; await refresh(); } catch (e) { toast(e.message, { error: true }); } finally { PG_BUSY = false; }
  };
  const range = periodLine(R0, { sub: perSub(R0), onMove: (off) => go(R0.gran, off), onGran: (g) => go(g, 0), cls: "evo-line" });
  return h("div", null,
    h("div", { class: "prog-head" }, h("h2", { class: "vt" }, "Evolución")),
    range,
    // Una tarjeta pequeña por tema (valor del periodo, un dato y su minigráfica); al tocarla, la ficha con todo y el acceso a cada día
    evoGrid(P, ws, lastAvg, dW, avgN, cal));
}
// Minigráficas de las tarjetas: línea o barras, sin ejes
function sparkLine(vals, col) {
  const v = vals.filter((x) => x != null); if (v.length < 2) return h("div", { class: "evc-ch" });
  const lo = Math.min(...v), hi = Math.max(...v), W = 120, H = 34, n = vals.length;
  const pts = vals.map((x, i) => x == null ? null : [(i / (n - 1)) * (W - 6) + 3, H - 4 - ((x - lo) / ((hi - lo) || 1)) * (H - 8)]).filter(Boolean);
  const NS = "http://www.w3.org/2000/svg", svg = document.createElementNS(NS, "svg"); svg.setAttribute("viewBox", `0 0 ${W} ${H}`); svg.setAttribute("class", "evc-ch");
  const p = document.createElementNS(NS, "polyline"); p.setAttribute("points", pts.map((q) => q.join(",")).join(" ")); p.setAttribute("fill", "none"); p.setAttribute("stroke", col); p.setAttribute("stroke-width", "2"); p.setAttribute("stroke-linejoin", "round"); p.setAttribute("stroke-linecap", "round");
  const last = pts[pts.length - 1], c = document.createElementNS(NS, "circle"); c.setAttribute("cx", last[0]); c.setAttribute("cy", last[1]); c.setAttribute("r", "3"); c.setAttribute("fill", col);
  svg.append(p, c); return svg;
}
function sparkBars(vals, col, goal) {
  const mx = Math.max(goal || 0, ...vals.map((x) => x || 0)) || 1;
  return h("div", { class: "evc-bars" }, vals.slice(-16).map((x) => h("i", { style: { height: Math.max(6, 100 * (x || 0) / mx) + "%", background: col, opacity: goal && (x || 0) < goal ? 0.45 : 1 } })));
}
function evoGrid(P, ws, lastAvg, dW, avgN, cal) {
  const R = evoR(), per = R.per;
  const card = (ic, col, title, val, unit, sub, chart, open) => h("button", { class: "evc", onclick: () => { SR = null; open(); } },
    h("div", { class: "evc-h" }, h("span", { class: "evc-ic", style: { color: col, background: `color-mix(in srgb, ${col} 14%, transparent)` } }, ic), h("b", null, title), icon("right")),
    h("div", { class: "evc-v num" }, val, unit ? h("small", null, " " + unit) : null), h("div", { class: "evc-s" }, sub), chart);
  const hist = P.history || [], logged = hist.filter((d) => d.entries > 0);
  const tdee = hist.filter((d) => d.tdee && d.tdee_complete).map((d) => d.tdee), avgT = tdee.length ? tdee.reduce((a, x) => a + x, 0) / tdee.length : null;
  const steps = hist.filter((d) => d.steps != null), avgS = steps.length ? steps.reduce((a, d) => a + d.steps, 0) / steps.length : null, goal = P.steps_goal || 8000;
  const t = P.training || {}, sup = (P.supplements || []).filter((x) => x.pct30 != null && !/p[ií]ldora/i.test(x.name || ""));
  const supAvg = sup.length ? sup.reduce((a, x) => a + x.pct30, 0) / sup.length : null, supTop = [...sup].sort((a, b) => b.pct30 - a.pct30)[0];
  const weeks = []; for (let i = 0; i < Math.min(8, Math.ceil(R.days / 7)); i++) weeks.unshift(((t.by_week || [])[i] || {}).n || 0);
  const grid = h("div", { class: "evg" },
    card("⚖", "#5b6ee1", "Peso", lastAvg ? kgf(lastAvg.avg7) : "—", "kg", dW != null ? `${signedKg(dW)} kg ${per}` : "media de 7 días", sparkLine(ws.map((w) => w.avg7), "#5b6ee1"), () => weightMore(P)),
    card("🍴", "#2f8f6b", "Alimentación", avgN.kcal != null ? fmt(avgN.kcal) : "—", "kcal/día", avgN.kcal != null ? chipsOf(avgN) : "sin días apuntados", sparkBars(logged.map((d) => d.kcal), "#2f8f6b"), () => foodMore(P)),
    card("🔥", "#e07a3a", "Gasto", avgT ? fmt(avgT) : "—", "kcal/día", cal.observed_maintenance != null ? `Real según tu peso: ${fmt(cal.observed_maintenance)}` : "estimado", sparkLine(hist.map((d) => d.tdee_complete ? d.tdee : null), "#e07a3a"), () => gastoMore(P)),
    card("👟", "#d6a23a", "Pasos", avgS ? fmt(avgS) : "—", "al día", steps.length ? `Objetivo cumplido ${steps.filter((d) => d.steps >= goal).length} de ${steps.length} días` : "sin datos", sparkBars(steps.map((d) => d.steps), "#d6a23a", goal), () => stepsMore(P.history, P.steps_goal)),
    card("🏋", "#4a73d9", "Entrenos", t.per_week != null ? fmt(t.per_week, 1) : "—", "/semana", t.minutes ? `${fmt(Math.floor(t.minutes / 60))} h ${fmt(t.minutes % 60)} min ${per}` : "sin entrenos", sparkBars(weeks, "#4a73d9"), () => { location.hash = "#/training"; }),
    sup.length ? card("💊", "#8a6dd1", "Suplementos", fmt(supAvg), "% constancia", sup.length > 1 ? `${sup.length} suplementos` : supTop ? supTop.name : "", sparkBars(sup.map((x) => x.pct30), "#8a6dd1"), () => { const sp = suppStatsPanel(sup); if (sp) sp.classList.add("flat", "bare"); pgSheet("Suplementos", sp, (v) => { const s2 = suppStatsPanel((v.progress.supplements || []).filter((x) => x.pct30 != null && !/p[ií]ldora/i.test(x.name || ""))); if (s2) s2.classList.add("flat", "bare"); return pgSheet("Suplementos", s2); }); }) : null);
  // Con reloj: sueño, pulso y recuperación. Se pintan al momento con lo último que se cargó para ese periodo (sin saltos);
  // la primera vez, una tarjeta «cargando» en su sitio. Luego se piden de nuevo y solo se cambia la tarjeta si algo cambió.
  const days = R.k, C = (S.evoCache ||= {}), sk = () => h("div", { class: "evc sk", "aria-hidden": "true" }, h("i"), h("i"), h("i"));
  const mk = {
    sleep: (r) => r && r.noches.length ? card("☾", "#6b5bd2", "Sueño", hmDur(r.resumen.media_min), "media", `Te duermes ${r.resumen.hora_media} ± ${r.resumen.desvio_min} min`, sparkBars(r.noches.map((x) => x.dormido_min), "#8a86e6", r.resumen.objetivo_min), () => sleepMore(r)) : null,
    // Sin pulso en reposo (relojes que solo pasan mín. y máx. por hora): el mínimo de cada día
    fc: (f) => f && f.dias.length ? (f.reposo_ultimo != null || !f.dias.some((x) => x.min)
      ? card("♥", "#d9473f", "Pulsaciones", f.reposo_ultimo ?? "—", "lpm en reposo", f.reposo_media ? `Media del periodo: ${f.reposo_media}` : "", sparkLine(f.dias.map((x) => x.reposo), "#d9473f"), () => fcMore(f))
      : card("♥", "#d9473f", "Pulsaciones", [...f.dias].reverse().find((x) => x.min).min, "lpm mínimo", "Tu reloj no da el pulso en reposo", sparkLine(f.dias.map((x) => x.min), "#d9473f"), () => fcMore(f))) : null,
    rec: (r) => { if (!r || !r.dias.length) return null; const u = r.ultimo, lv = u ? recLevel(u.puntos) : null;
      return card("↻", "#1f9e8f", "Recuperación", u ? String(u.puntos) : "—", u ? "/ 100" : "", u ? h("span", null, h("span", { class: "slb " + lv[0] }, lv[1]), ` · media ${r.media}`) : `Faltan ${r.faltan || 1} noches con el reloj`,
        sparkBars(r.dias.map((x) => x.puntos || 0), "#1f9e8f"), () => recMore(r)); },
  };
  // Ciclo (si está activado) y Alcohol y descanso (si has bebido en el periodo): sin «cargando», solo salen si hay algo
  mk.ciclo = (c) => { if (!c || !c.activo) return null; const hd = cycHead(c), p = c.pildora, pr = c.prediccion;
    let strip = null;
    if (c.metodo === "pildora" && p && p.estado && p.estado.on) { const s_ = p.estado, L = s_.on + s_.off;
      strip = h("div", { class: "cyc-strip" }, Array.from({ length: L }, (_, i) => h("i", { class: (i >= s_.on ? "r" : "") + (i === s_.dia - 1 ? " on" : "") }))); }
    else if (pr) { const L = Math.round(pr.media), dn = Math.min(pr.dia, L), rl = Math.round(c.stats.regla_media || 5), fo = pr.fertil ? daysBetween(pr.inicio_ultima, pr.fertil[0]) : -1;
      strip = h("div", { class: "cyc-strip" }, Array.from({ length: L }, (_, i) => h("i", { class: (i < rl ? "b" : fo >= 0 && i >= fo && i <= fo + 5 ? "f" : "") + (i === dn - 1 ? " on" : "") }))); }
    return card("♀", "#d0577e", "Ciclo", hd.big, "", hd.right ? `${hd.right[0]} ${hd.right[1]}` : hd.sub, strip, () => cycEvo()); };
  mk.alc = (a) => a && (a.dias_con || a.alguna_vez) ? card("🍷", "#9b4d6a", "Alcohol y descanso", fmt(a.por_semana_g), "g/semana",
    a.con && a.sin && a.con.recuperacion != null && a.sin.recuperacion != null ? `Recuperación ${fmt(a.con.recuperacion)} con alcohol, ${fmt(a.sin.recuperacion)} sin` : a.dias_con ? `${a.dias_con} día${a.dias_con > 1 ? "s" : ""} con alcohol ${per}` : `Nada de alcohol ${per}`,
    sparkBars(a.dias.slice(-16).map((x) => x.g), "#9b4d6a"), () => alcoholSheet(a)) : null;
  const urls = { sleep: "/api/sleep?dias=", fc: "/api/fc?dias=", rec: "/api/recuperacion?dias=", ciclo: "/api/ciclo?x=", alc: "/api/alcohol?dias=" };
  // Mientras se recarga (llegan datos nuevos del móvil cada pocos minutos) se queda la tarjeta de antes: nada aparece y desaparece.
  // Ciclo y Alcohol solo llevan «cargando» si ya salieron alguna vez (si no los usas, no hay hueco que salte).
  let seen = {}; try { seen = JSON.parse(localStorage.getItem("evoSeen") || "{}"); } catch (_) { /* sin almacenamiento */ }
  const St = S.evoStale || {};
  for (const k of ["sleep", "fc", "rec", "ciclo", "alc"]) {
    const key = k + days, had = key in C, old = !had && key in St, oldV = old ? St[key] : undefined;
    let el = (had ? mk[k](C[key]) : old ? mk[k](St[key]) : (k === "ciclo" || k === "alc") && !seen[k] ? null : sk()) || document.createComment(k);  // sin datos: un hueco invisible que guarda su sitio
    grid.append(el);
    const put = (n) => { const x = n || document.createComment(k); if (el.isConnected) el.replaceWith(x); el = x;
      if (n && !seen[k]) { seen[k] = 1; try { localStorage.setItem("evoSeen", JSON.stringify(seen)); } catch (_) { /* nada */ } } };
    if (!had) api("GET", urls[k] + `${R.days}&hasta=${R.to}`).then((v) => { C[key] = v; delete St[key];
      if (!(old && JSON.stringify(v) === JSON.stringify(oldV))) put(mk[k](v)); }).catch(() => { if (!old) put(null); });
  }
  return grid;
}
// Al cambiar de periodo dentro de la ficha: la misma ficha con los datos de ese periodo (o «sin datos»)
const fcReopen = (v) => v.fc && v.fc.dias.length ? fcMore(v.fc) : pgNoData("Pulsaciones", fcReopen);
const recReopen = (v) => v.rec && v.rec.dias.length ? recMore(v.rec) : pgNoData("Recuperación", recReopen);
const sleepReopen = (v) => v.sleep && v.sleep.noches.length ? sleepMore(v.sleep) : pgNoData("Sueño", sleepReopen);
function pgNoData(title, reopen) { return pgSheet(title, h("div", { class: "card empty flat" }, h("p", { class: "muted" }, "Sin datos en este periodo.")), reopen); }
function fcMore(f) {
  const kpi = (l, v, s_) => h("div", { class: "kpi" }, h("div", { class: "l" }, l), h("div", { class: "v num" }, v), h("div", { class: "s" }, s_ || ""));
  const mx = f.dias.filter((x) => x.max).map((x) => x.max), first = f.dias.find((x) => x.reposo), last = [...f.dias].reverse().find((x) => x.reposo);
  const dR = first && last && first !== last ? last.reposo - first.reposo : null;
  // Cada día: la barra va del reposo al máximo del día; la raya es la media y el punto, el reposo
  const top = Math.max(...mx, 120) * 1.04, bot = Math.min(...f.dias.map((x) => x.reposo || x.media || x.min || 60)) * 0.9, y = (v) => 100 * (v - bot) / (top - bot);
  const lastD = f.dias[f.dias.length - 1];
  const chart = h("div", { class: "card panel flat" }, h("div", { class: "hrb-st", style: { marginTop: 0 } }, "Cada día"),
    h("div", { class: "fcd" }, f.dias.map((x) => h("button", { class: "fcd-c", "data-tip": `${dateLabel(x.fecha, { weekday: "long", day: "numeric", month: "short" })}\nEn reposo | ${x.reposo ?? "—"} lpm\nMedia | ${x.media ?? "—"} lpm` + (x.media == null && x.min ? `\nMínimo | ${x.min} lpm` : "") + `\nMáximo | ${x.max ?? "—"} lpm`, onclick: () => fcDaySheet(x.fecha) },
      x.max && (x.reposo || x.media || x.min) ? h("i", { class: "fcd-r", style: { bottom: y(x.reposo || x.media || x.min) + "%", height: (y(x.max) - y(x.reposo || x.media || x.min)) + "%" } }) : null,
      x.media ? h("u", { style: { bottom: y(x.media) + "%" } }) : null, x.reposo ? h("s", { style: { bottom: y(x.reposo) + "%" } }) : null))),
    h("div", { class: "slst-x faint" }, h("span", null, dateLabel(f.dias[0].fecha, { day: "numeric", month: "short" })), h("span", null, dateLabel(lastD.fecha, { day: "numeric", month: "short" }))),
    h("div", { class: "p-leg slst-l" }, h("span", null, h("i", { class: "fcl-s" }), "Reposo"), h("span", null, h("i", { class: "fcl-u" }), "Media"), h("span", null, h("i", { class: "fcl-r" }), "Hasta el máximo")));
  // Tu pulso en reposo frente a la gente de tu edad y sexo (tablas de referencia habituales), su tendencia y tu máximo
  const P_ = f.perfil || {}, rm = f.reposo_media, sc = rhrScale(P_.edad, P_.sexo), lvI = rm && sc ? sc.findIndex((x) => rm <= x[1]) : -1;
  const scaleEl = rm && sc ? h("div", { class: "rhr" },
    h("div", { class: "rhr-h" }, h("b", { class: "num" }, rm + " lpm"), h("span", { class: "slb " + (lvI <= 2 ? "ok" : lvI <= 4 ? "mid" : "low") }, RHR_L[Math.max(0, lvI)]),
      h("span", { class: "faint sm" }, `en reposo, media del periodo · ${P_.sexo === "M" ? "mujeres" : "hombres"} de ${P_.edad} años`)),
    h("div", { class: "rhr-bar" }, sc.map((x, i) => h("i", { class: "rhr-s" + (i === lvI ? " on" : ""), "data-tip": `${RHR_L[i]}\n${i ? (x[1] >= 300 ? `más de ${sc[i - 1][1]}` : `${sc[i - 1][1] + 1}–${x[1]}`) : `hasta ${x[1]}`} lpm en reposo` }))),
    h("div", { class: "rhr-x faint" }, h("span", null, "Atleta"), h("span", null, "Media"), h("span", null, "Alta"))) : null;
  const tr = f.tendencia;
  pgSheet("Pulsaciones", [
    pgDays("las pulsaciones de cada día, hora a hora", () => fcDaySheet(lastD.fecha)),
    scaleEl,
    h("div", { class: "kpis k3" }, kpi("Último en reposo", f.reposo_ultimo ? f.reposo_ultimo + " lpm" : "—", tr != null ? (Math.abs(tr) < 1 ? "estable" : `${tr > 0 ? "+" : ""}${fmt(tr, 1)} en el periodo`) : ""),
      kpi("Máximo visto", P_.fc_max_observada ? P_.fc_max_observada + " lpm" : "—", "último año"), kpi("Máximo teórico", P_.fc_max_formula ? P_.fc_max_formula + " lpm" : "—", P_.fc_max_usada && P_.fc_max_usada !== P_.fc_max_formula ? `zonas con ${P_.fc_max_usada}` : "208 − 0,7 × edad")),
    chart,
    (f.fuera_de_rango || []).length ? h("div", { class: "note warn" }, `Reposo fuera de lo normal (menos de 40 o más de 100) ${f.fuera_de_rango.length === 1 ? "el " + dateLabel(f.fuera_de_rango[0], { day: "numeric", month: "short" }) : f.fuera_de_rango.length + " días"}. Si se repite sin motivo (fiebre, entreno, error del reloj), coméntalo con el médico.`)
      : h("div", { class: "note" }, "Sin días con el reposo fuera de lo normal (menos de 40 o más de 100). Si baja con las semanas, mejora la forma; si sube varios días seguidos, cansancio, poco sueño, alcohol o enfermedad.")],
    fcReopen);
}
// Pulso en reposo de referencia por edad y sexo (tope de cada nivel, lpm): atleta, excelente, buena, bien, normal, algo alta, alta
const RHR_L = ["Atleta", "Excelente", "Buena", "Bien", "Normal", "Algo alta", "Alta"];
const RHR_T = { H: [[25, [55, 61, 65, 69, 73, 81]], [35, [54, 61, 65, 70, 74, 81]], [45, [56, 62, 66, 70, 75, 82]], [55, [57, 63, 67, 71, 76, 83]], [65, [56, 61, 67, 71, 75, 81]], [200, [55, 61, 65, 69, 73, 79]]],
  M: [[25, [60, 65, 69, 73, 78, 84]], [35, [59, 64, 68, 72, 76, 82]], [45, [59, 64, 69, 73, 78, 84]], [55, [60, 65, 69, 73, 77, 83]], [65, [59, 64, 68, 73, 77, 83]], [200, [59, 64, 68, 72, 76, 84]]] };
const rhrScale = (age, sex) => { if (!age) return null; const t = (RHR_T[sex === "M" ? "M" : "H"].find((x) => age <= x[0]) || [0, []])[1]; return [...t, 300].map((x, i) => [i, x]); };
// Un día de pulsaciones: la curva del día entero (con los entrenos marcados), reposo, media y máximo; ‹ › para moverse
let FCD_SH = null;
async function fcDaySheet(d) {
  // Se abre al momento con «cargando» (la gráfica del día tarda un poco); al cambiar de día, la que hay se atenúa mientras carga
  const open = FCD_SH && FCD_SH.el.isConnected;
  if (!open) FCD_SH = sheet("Pulsaciones", [navBar(d, () => {}), h("div", { class: "sk-load" }, h("i", { class: "spin" }), "Cargando…")], null, { wide: true, key: "fcday" });
  const b0 = FCD_SH.el.querySelector(".sheet-b"); if (open && b0) b0.classList.add("pg-loading");
  let r;
  try { r = await api("GET", `/api/days/${d}/hr`); } catch (e) { if (b0) b0.classList.remove("pg-loading"); return toast(e.message, { error: true }); }
  if (b0) b0.classList.remove("pg-loading");
  if (!FCD_SH.el.isConnected) return;  // cerrada mientras cargaba
  const kpi = (l, v, s_) => h("div", { class: "kpi" }, h("div", { class: "l" }, l), h("div", { class: "v num" }, v), h("div", { class: "s" }, s_ || ""));
  const nav = (n) => h("button", { class: "icon-btn", "aria-label": n < 0 ? "Día anterior" : "Día siguiente", disabled: n > 0 && d >= todayISO(), onclick: () => fcDaySheet(addDays(d, n)) }, icon(n < 0 ? "left" : "right"));
  const body = r && ((r.serie || []).length || (r.rangos || []).length) ? [
    h("div", { class: "kpis k3" }, kpi("En reposo", r.reposo ? r.reposo + " lpm" : "—", "del reloj"),
      r.media != null ? kpi("Media", r.media + " lpm", `${r.muestras} medidas`) : kpi("Mínimo", r.min ? r.min + " lpm" : "—", "del día"),
      kpi("Máximo", r.max ? r.max + " lpm" : "—", r.max_hora || "")),
    h("div", { class: "card panel flat" }, h("div", { class: "hrb-st", style: { marginTop: 0 } }, "Hora a hora"), fcDayChart(r),
      h("div", { class: "p-leg slst-l" }, (r.sueno || []).length ? h("span", null, h("i", { class: "fcl-sl" }), "Dormido") : null,
        (r.entrenos || []).length ? h("span", null, h("i", { class: "fcl-w" }), (r.entrenos || []).map((w) => w.titulo).join(", ")) : null)),
    !r.serie.length && (r.rangos || []).length ? h("div", { class: "note" }, "Tu reloj solo pasa el mínimo y el máximo de cada hora, no cada medida: por eso no hay media ni pulso en reposo.") : null,
  ] : [h("div", { class: "note" }, "Sin pulsaciones este día.")];
  const full = [navBar(d, (d2) => d2 <= todayISO() && fcDaySheet(d2)), ...body];
  if (FCD_SH && FCD_SH.el.isConnected) FCD_SH.set("Pulsaciones", full, null, { wide: true }); else FCD_SH = sheet("Pulsaciones", full, null, { wide: true, key: "fcday" });
}
// Gráficas de línea (pulso del día, pulso del entreno): como peso y pasos, línea vertical y punto en la muestra más
// cercana, con el tooltip encima. Ratón: al pasar. Dedo: al tocar, sigue al deslizar de lado y se quita al soltar.
// pts: [[x, y, texto], …] en coordenadas del viewBox (x ordenadas); y0–y1: alto de la línea vertical.
function lineScrub(svg, W, pts, y0, y1) {
  if (!pts.length) return;
  const NS = "http://www.w3.org/2000/svg", E = (t, a) => { const e = document.createElementNS(NS, t); for (const k in a) e.setAttribute(k, a[k]); return e; };
  const vl = E("line", { y1: y0, y2: y1, class: "lsc-l", "vector-effect": "non-scaling-stroke" }), dot = E("ellipse", { rx: 4.5, ry: 4.5, class: "lsc-p", "vector-effect": "non-scaling-stroke" }), grp = E("g", { class: "lsc hidden" });
  grp.append(vl, dot); svg.append(grp);
  const move = (ev) => {
    const r = svg.getBoundingClientRect(); if (!r.width) return;
    const cx = (ev.clientX - r.left) / r.width * W;
    let lo = 0, hi = pts.length - 1; while (hi - lo > 1) { const m = (lo + hi) >> 1; if (pts[m][0] < cx) lo = m; else hi = m; }
    const p = Math.abs(pts[lo][0] - cx) <= Math.abs(pts[hi][0] - cx) ? pts[lo] : pts[hi];
    const vb = svg.viewBox.baseVal;  // con preserveAspectRatio="none" el punto se estiraría: se compensa
    dot.setAttribute("rx", 4.5 * vb.width / r.width); dot.setAttribute("ry", 4.5 * vb.height / r.height);
    vl.setAttribute("x1", p[0]); vl.setAttribute("x2", p[0]); dot.setAttribute("cx", p[0]); dot.setAttribute("cy", p[1]); grp.classList.remove("hidden");
    showTipAt(p[2], dot, ev.pointerType === "mouse" ? null : svg);
  };
  const leave = () => { grp.classList.add("hidden"); hideTip(); };
  svg.addEventListener("pointermove", (e) => { if (e.pointerType === "mouse") move(e); });
  svg.addEventListener("pointerleave", (e) => { if (e.pointerType === "mouse") leave(); });
  touchHold(svg, move, leave);
}
function fcDayChart(r) {
  const pts = r.serie.map(([t, v]) => [(+t.slice(0, 2) * 60 + +t.slice(3, 5)) / 1440, v]), RG = r.rangos || [];
  const all = [...pts.map((p) => p[1]), ...RG.flatMap((x) => [x[2], x[3]])];
  const lo = Math.min(...all) - 5, hi = Math.max(...all) + 5, W = 600, H = 150;
  const NS = "http://www.w3.org/2000/svg", svg = document.createElementNS(NS, "svg"); svg.setAttribute("viewBox", `0 0 ${W} ${H + 16}`); svg.setAttribute("class", "fcd-svg");
  const el = (n, a) => { const e = document.createElementNS(NS, n); for (const k in a) e.setAttribute(k, a[k]); return e; };
  const band = (w, cls) => { const a = (+w.inicio.slice(0, 2) * 60 + +w.inicio.slice(3)) / 1440, b = (+w.fin.slice(0, 2) * 60 + +w.fin.slice(3)) / 1440;
    svg.append(el("rect", { x: a * W, y: 0, width: Math.max(2, (b - a) * W), height: H, class: cls })); };
  (r.sueno || []).forEach((w) => band(w, "fcd-s")); (r.entrenos || []).forEach((w) => band(w, "fcd-w"));
  let path = "", prev = null;
  for (const [x, v] of pts) { const X = x * W, Y = H - ((v - lo) / (hi - lo)) * H; path += (prev != null && x - prev < 5 / 1440 ? "L" : "M") + X.toFixed(1) + "," + Y.toFixed(1); prev = x; }
  if (path) svg.append(el("path", { d: path, class: "fcd-l" }));
  // Rangos por hora (relojes que solo pasan mín. y máx. de cada hora): una barra de mín. a máx. en cada hora
  const mm0 = (t) => +t.slice(0, 2) * 60 + +t.slice(3, 5), yv = (v) => H - ((v - lo) / (hi - lo)) * H;
  for (const [a, b, mn, mx] of RG) { const x0 = mm0(a) / 1440 * W, x1 = mm0(b) / 1440 * W, w = Math.max(3, (x1 - x0) * 0.55);
    svg.append(el("rect", { x: (x0 + x1) / 2 - w / 2, y: yv(mx), width: w, height: Math.max(2, yv(mn) - yv(mx)), rx: Math.min(3, w / 2), class: "fcd-rg" })); }
  for (const hh of [0, 6, 12, 18, 24]) { const t = el("text", { x: Math.min(W - 14, Math.max(0, hh / 24 * W)), y: H + 13, class: "fcd-t" }); t.textContent = String(hh).padStart(2, "0"); svg.append(t); }
  // Tooltip: cada muestra (hora y lpm) y si era sueño o entreno, con la línea vertical que sigue al ratón o al dedo
  const mm = (t) => +t.slice(0, 2) * 60 + +t.slice(3, 5), inW = (ws, m) => (ws || []).find((w) => m >= mm(w.inicio) && m < mm(w.fin));
  const tipOf = (m) => { const w = inW(r.entrenos, m), sl = inW(r.sueno, m); return w ? " · " + (w.titulo || "entreno") : sl ? " · durmiendo" : ""; };
  lineScrub(svg, W, [...r.serie.map(([t, v]) => { const m = mm(t);
    return [m / 1440 * W, H - ((v - lo) / (hi - lo)) * H, `${t.slice(0, 5)}${tipOf(m)}\nPulso | ${v} lpm`]; }),
    ...RG.map(([a, b, mn, mx]) => [(mm(a) + mm(b)) / 2 / 1440 * W, yv(mx), `${a}–${b}${tipOf(mm(a) + 1)}\nMínimo | ${mn} lpm\nMáximo | ${mx} lpm`])].sort((p, q) => p[0] - q[0]), 0, H);
  return svg;
}
// Recuperación (con reloj): cada mañana, la HRV y el pulso dormido frente a tu media de 30 noches, más la puntuación del sueño
const recLevel = (p) => p >= 67 ? ["ok", "Alta"] : p >= 34 ? ["mid", "Normal"] : ["low", "Baja"];
function recMore(r) {
  const kpi = (l, v, s_) => h("div", { class: "kpi" }, h("div", { class: "l" }, l), h("div", { class: "v num" }, v), h("div", { class: "s" }, s_ || ""));
  const u = r.ultimo, ok = r.dias.filter((x) => x.puntos != null);
  const part = (l, v, ref, unit, s_) => h("div", { class: "rec-p" }, h("div", { class: "grow" }, h("b", null, l), h("span", { class: "faint sm" }, s_)),
    h("div", { class: "rec-v" }, h("b", { class: "num" }, v == null ? "—" : `${v} ${unit}`), ref != null ? h("span", { class: "faint sm num" }, `media ${ref}`) : null));
  pgSheet("Recuperación", [
    pgDays("la recuperación de cada mañana y de dónde sale", () => recDaySheet(u ? u.fecha : r.dias[r.dias.length - 1].fecha)),
    u ? h("div", { class: "rec-hero" }, h("b", { class: "num" }, u.puntos), h("div", null, h("span", { class: "slb " + recLevel(u.puntos)[0] }, recLevel(u.puntos)[1]),
      h("div", { class: "faint sm" }, dateLabel(u.fecha, { weekday: "long", day: "numeric", month: "long" })))) : h("div", { class: "note" }, `Faltan ${r.faltan || 1} noches con el reloj para tener tu media.`),
    u ? h("div", { class: "rec-ps" },
      part("HRV", u.hrv, u.hrv_base, "ms", "por encima de tu media, mejor"),
      part("Pulso dormido", u.fc, u.fc_base, "lpm", "por debajo de tu media, mejor"),
      part("Sueño", u.sueno, null, "puntos", "puntuación de la noche")) : null,
    ok.length > 1 ? h("div", { class: "card panel flat" }, h("div", { class: "hrb-st", style: { marginTop: 0 } }, "Cada mañana"),
      h("div", { class: "slst rec-b" }, ...r.dias.map((x) => h("button", { class: "slst-c", "data-tip": `${dateLabel(x.fecha, { weekday: "long", day: "numeric", month: "short" })}\n` + (x.puntos == null ? "Sin datos" : `Recuperación | ${x.puntos} · ${recLevel(x.puntos)[1]}`), onclick: () => sleepSheet(x.fecha, true) },
        h("i", { class: "rb " + (x.puntos == null ? "na" : recLevel(x.puntos)[0]), style: { height: (x.puntos == null ? 4 : Math.max(4, x.puntos)) + "%" } })))),
      h("div", { class: "slst-x faint" }, h("span", null, dateLabel(r.dias[0].fecha, { day: "numeric", month: "short" })), h("span", null, dateLabel(r.dias[r.dias.length - 1].fecha, { day: "numeric", month: "short" })))) : null,
    h("div", { class: "kpis k3" }, kpi("Media", r.media != null ? String(r.media) : "—", `${ok.length} mañanas`), kpi("Altas", String(ok.filter((x) => x.puntos >= 67).length), "67 o más"), kpi("Bajas", String(ok.filter((x) => x.puntos < 34).length), "menos de 34")),
    h("div", { class: "note" }, "40 % la HRV de la noche frente a tu media de 30 noches, 30 % el pulso dormido frente al suyo y 30 % la puntuación del sueño. Una mañana baja suele ser mala noche, alcohol, entreno muy duro o enfermedad; lo que cuenta es la tendencia.")],
    recReopen);
}
// Gasto: de qué se compone de media, cada día, lo real según el peso y la calibración
function gastoMore(P) {
  const hist = (P.history || []).filter((d) => d.tdee_complete && d.parts), cal = P.calibration || {};
  const kpi = (l, v, s_) => h("div", { class: "kpi" }, h("div", { class: "l" }, l), h("div", { class: "v num" }, v), h("div", { class: "s" }, s_ || ""));
  const avg = (f) => hist.length ? hist.reduce((a, d) => a + (f(d) || 0), 0) / hist.length : null;
  const K = [["bmr", "Metabolismo basal", "#c9b79c"], ["neat", "Día a día", "#e3a35a"], ["pasos", "Pasos", "#d6a23a"], ["entreno", "Entrenos", "#4a73d9"], ["tef", "Digestión", "#9aa3ad"]];
  const m = Object.fromEntries(K.map(([k]) => [k, avg((d) => d.parts[k])])), tot = avg((d) => d.tdee);
  const obs = cal.observed_maintenance, diff = obs != null && tot ? obs - tot : null;
  const mxD = Math.max(...hist.map((d) => d.tdee), 1) * 1.05;
  const cp = calPanel(cal); if (cp) cp.classList.add("flat");
  pgSheet("Gasto", [
    pgDays("de qué se compone el gasto de cada día", () => openDay(hist.length ? hist[hist.length - 1].date : todayISO(), (st) => energySheet(st))),
    h("div", { class: "kpis k3" }, kpi("Gasto medio", tot ? fmt(tot) : "—", "kcal al día, estimado"), kpi("Según tu peso", obs != null ? fmt(obs) : "—", obs != null ? "kcal al día" : "faltan semanas de datos"),
      kpi("Diferencia", diff != null ? (diff > 0 ? "+" : "") + fmt(diff) : "—", diff != null ? (Math.abs(diff) < 100 ? "cuadra" : diff > 0 ? "gastas más" : "gastas menos") : "")),
    tot ? h("div", { class: "card panel flat" }, h("div", { class: "hrb-st", style: { marginTop: 0 } }, "De qué se compone"),
      h("div", { class: "gst-bar" }, K.map(([k, , c]) => m[k] ? h("i", { style: { flex: String(m[k]), background: c }, "data-tip": `${K.find((q) => q[0] === k)[1]}\n${fmt(m[k])} kcal al día · ${Math.round(100 * m[k] / tot)} %` }) : null)),
      h("div", { class: "gst-l" }, K.map(([k, l, c]) => h("div", null, h("i", { style: { background: c } }), h("span", null, l), h("b", { class: "num" }, fmt(m[k] || 0)), h("span", { class: "faint num" }, Math.round(100 * (m[k] || 0) / tot) + " %"))))) : null,
    hist.length > 1 ? h("div", { class: "card panel flat" }, h("div", { class: "hrb-st", style: { marginTop: 0 } }, "Cada día"),
      h("div", { class: "slst gst-d" }, ...hist.map((d) => h("button", { class: "slst-c", "data-tip": `${dateLabel(d.date, { weekday: "long", day: "numeric", month: "short" })}\nTotal | ${fmt(d.tdee)} kcal\n` + K.filter(([k]) => d.parts[k]).map(([k, l]) => `${l} | ${fmt(d.parts[k])}`).join("\n"), onclick: () => openDay(d.date, (st) => energySheet(st)) },
        ...[...K].reverse().map(([k, , c]) => h("i", { style: { height: (100 * (d.parts[k] || 0) / mxD) + "%", background: c } }))))),
      h("div", { class: "slst-x faint" }, h("span", null, dateLabel(hist[0].date, { day: "numeric", month: "short" })), h("span", null, dateLabel(hist[hist.length - 1].date, { day: "numeric", month: "short" })))) : null,
    cp], (v) => gastoMore(v.progress));
}
// Sueño (solo con reloj): media, puntuación y hora de dormir del periodo, y las horas de cada noche frente al objetivo
function sleepPanel() {
  const box = h("div", { class: "card panel hidden" });
  api("GET", "/api/sleep?dias=30").then((r) => {
    if (!r.noches.length) return;
    const R = r.resumen, kpi = (l, v, s_) => h("div", { class: "kpi" }, h("div", { class: "l" }, l), h("div", { class: "v num" }, v), h("div", { class: "s" }, s_ || ""));
    const mx = Math.max(R.objetivo_min, ...r.noches.map((x) => x.dormido_min)) * 1.08;
    const bars = h("div", { class: "slbars" }, h("i", { class: "slb-goal", style: { bottom: (100 * R.objetivo_min / mx) + "%" } }),
      ...r.noches.map((x) => h("span", { "data-tip": `${dateLabel(x.fecha, { weekday: "long", day: "numeric", month: "short" })}\nDormido | ${hmDur(x.dormido_min)}\nPuntuación | ${x.puntos}`, onclick: () => sleepSheet(x.fecha, true),
        style: { height: (100 * x.dormido_min / mx) + "%" }, class: x.dormido_min >= R.objetivo_min ? "ok" : "" })));
    box.replaceChildren(pgHead("Sueño", `objetivo ${hmDur(R.objetivo_min)}`, () => sleepMore(r)),
      h("div", { class: "kpis k3" }, kpi("Media", hmDur(R.media_min), `${R.noches} noches`), kpi("Puntuación", String(R.puntos), slLevel(R.puntos)[1].toLowerCase()), kpi("Te acuestas", R.hora_media, `± ${R.desvio_min} min`)),
      bars);
    box.classList.remove("hidden");
  }).catch(() => {});
  return box;
}
function sleepMore(r) {
  const R = r.resumen, kpi = (l, v, s_) => h("div", { class: "kpi" }, h("div", { class: "l" }, l), h("div", { class: "v num" }, v), h("div", { class: "s" }, s_ || ""));
  const last = r.noches[r.noches.length - 1];
  // Cada noche, su barra con las fases (profundo abajo, luego REM y ligero) y la línea del objetivo; al tocarla, esa noche
  const mx = Math.max(R.objetivo_min, ...r.noches.map((x) => x.dormido_min)) * 1.1;
  const chart = h("div", { class: "card panel flat" }, h("div", { class: "hrb-st", style: { marginTop: 0 } }, "Cada noche"),
    h("div", { class: "slst" }, h("i", { class: "slb-goal", style: { bottom: (100 * R.objetivo_min / mx) + "%" } }),
      ...r.noches.map((x) => h("button", { class: "slst-c", "data-tip": `${dateLabel(x.fecha, { weekday: "long", day: "numeric", month: "short" })}\nDormido | ${hmDur(x.dormido_min)}\nProfundo | ${hmDur(x.fases_min.deep || 0)}\nREM | ${hmDur(x.fases_min.rem || 0)}\nLigero | ${hmDur(x.fases_min.light || 0)}\nPuntuación | ${x.puntos}`, onclick: () => sleepSheet(x.fecha, true) },
        ...["deep", "rem", "light"].map((k) => h("i", { class: "hy " + k, style: { height: (100 * (x.fases_min[k] || 0) / mx) + "%" } }))))),
    h("div", { class: "slst-x faint" }, h("span", null, dateLabel(r.noches[0].fecha, { day: "numeric", month: "short" })), h("span", null, dateLabel(last.fecha, { day: "numeric", month: "short" }))),
    h("div", { class: "p-leg slst-l" }, ...[["deep", "Profundo"], ["rem", "REM"], ["light", "Ligero"]].map(([k, l]) => h("span", null, h("i", { class: "hy " + k }), l)), h("span", null, h("i", { class: "slb-gl" }), "Objetivo")));
  // Horario: a qué hora te duermes y te levantas cada noche (una barra de cada noche) y las medias
  const mm = (t) => { const v = +t.slice(0, 2) * 60 + +t.slice(3, 5); return v < 720 ? v + 1440 : v; };
  const ns = r.noches, t0 = Math.floor(Math.min(...ns.map((x) => mm(x.inicio))) / 60) * 60, t1 = Math.ceil(Math.max(...ns.map((x) => mm(x.fin))) / 60) * 60;
  const yp = (t) => 100 * (mm(t) - t0) / Math.max(60, t1 - t0), hh = (v) => String(Math.floor(v / 60) % 24).padStart(2, "0") + ":00";
  const reg = h("div", { class: "card panel flat" }, h("div", { class: "hrb-st", style: { marginTop: 0 } }, "Horario"),
    h("div", { class: "rgx-h" }, h("div", null, h("span", null, "Te duermes"), h("b", { class: "num" }, R.hora_media), h("small", { class: "faint num" }, `± ${R.desvio_min} min`)),
      h("div", null, h("span", null, "Te levantas"), h("b", { class: "num" }, R.levanta_media), h("small", { class: "faint num" }, `± ${R.levanta_desvio_min} min`))),
    h("div", { class: "rgx" }, h("div", { class: "rgx-y faint num" }, h("span", null, hh(t0)), h("span", null, hh(t1))),
      h("div", { class: "rgx-c" }, h("i", { class: "rgx-m", style: { top: yp(R.hora_media) + "%" } }), h("i", { class: "rgx-m", style: { top: yp(R.levanta_media) + "%" } }),
        ...ns.map((x) => h("button", { class: "rgx-b", "data-tip": `${dateLabel(x.fecha, { weekday: "long", day: "numeric", month: "short" })}\nTe dormiste | ${x.inicio}\nTe levantaste | ${x.fin}`, onclick: () => sleepSheet(x.fecha, true) },
          h("i", { style: { top: yp(x.inicio) + "%", height: Math.max(2, yp(x.fin) - yp(x.inicio)) + "%" } }))))),
    h("div", { class: "slst-x faint", style: { marginLeft: "40px" } }, h("span", null, dateLabel(ns[0].fecha, { day: "numeric", month: "short" })), h("span", null, dateLabel(last.fecha, { day: "numeric", month: "short" }))));
  const wakeC = ns.some((x) => x.despertares) ? h("div", { class: "card panel flat" }, h("div", { class: "hrb-st", style: { marginTop: 0 } }, "Despertares de más de 5 min"),
    h("div", { class: "faint sm pbar-s" }, `${fmt(R.despertares, 1)} por noche de media · 0–1 es lo normal`), periodBars(ns.map((x) => ({ fecha: x.fecha, v: x.despertares })), (v) => String(v), "wake", (d) => sleepSheet(d, true), "Despertares de más de 5 min | ")) : null;
  const sies = (r.siestas || []), sN = sies.filter((x) => x.min);
  const napC = sN.length ? h("div", { class: "card panel flat" }, h("div", { class: "hrb-st", style: { marginTop: 0 } }, "Siestas"),
    h("div", { class: "faint sm pbar-s" }, `${sN.length} en ${sies.length} días · ${Math.round(sN.reduce((q, x) => q + x.min, 0) / sN.length)} min de media`), periodBars(sies.map((x) => ({ fecha: x.fecha, v: x.min })), (v) => v + " min", "nap", (d) => sleepSheet(d, true), "Siesta | ")) : null;
  pgSheet("Sueño", [
    pgDays("cada noche con sus fases y lo de la noche", () => sleepSheet(last.fecha, true)),
    chart, reg, wakeC, napC,
    h("div", { class: "kpis k3" }, kpi("Media", hmDur(R.media_min), `objetivo ${hmDur(R.objetivo_min)}`), kpi("Puntuación", String(R.puntos), "de media"), kpi("Despertares", R.despertares != null ? fmt(R.despertares, 1) : "—", "de más de 5 min, por noche")),
    h("div", { class: "kpis k3" }, kpi("Entre semana", R.entre_semana_min ? hmDur(R.entre_semana_min) : "—", "por noche"), kpi("Fin de semana", R.finde_min ? hmDur(R.finde_min) : "—", "por noche"),
      kpi("Con objetivo", `${r.noches.filter((x) => x.dormido_min >= R.objetivo_min).length} de ${R.noches}`, "noches")),
    h("div", { class: "hrb-st" }, "Pulso"),
    h("div", { class: "kpis k3" }, kpi("En reposo", R.fc_reposo ? R.fc_reposo + " lpm" : "—", "media del reloj"), kpi("Dormido", R.fc_dormido ? fmt(R.fc_dormido) + " lpm" : "—", "media"), kpi("HRV", R.hrv ? fmt(R.hrv) + " ms" : "—", "media por noche"))],
    sleepReopen);
}
// Cabecera de las tarjetas de Evolución: el título y un «Más ›» discreto que abre la ficha con todo
const pgHead = (title, sub, more) => h("div", { class: "pgc-h" }, h("h3", null, title, sub ? h("span", { class: "pgc-sub" }, " · " + sub) : null),
  more ? h("button", { class: "pgc-more", onclick: more }, "Más", icon("right")) : null);
// Dentro de la ficha: el acceso a cada día (la misma ficha que al tocar la tarjeta en Hoy, con ‹ › para moverse).
// pgSheet lo saca del cuerpo y lo pone como botón «Días» al final de la línea del periodo.
const pgDays = (txt, fn) => ({ _days: fn, txt });
// Mientras abre el día (algunos tardan), el icono pasa a «cargando» y no se puede pulsar otra vez
const pgDaysBtn = (d) => { const b = h("button", { class: "btn sm pg-dbtn", title: "Ver " + d.txt, onclick: async () => {
  if (b.classList.contains("busy")) return; b.classList.add("busy"); const ic = b.firstChild, sp = h("i", { class: "spin" }); ic.replaceWith(sp);
  try { await d._days(); } finally { setTimeout(() => { sp.replaceWith(ic); b.classList.remove("busy"); }, 150); } } }, icon("list"), tx("Días")); return b; };
async function openDay(d, fn) { try { const st = await api("GET", "/api/state?date=" + (d || todayISO())); st._nav = true; fn(st); } catch (e) { toast(e.message, { error: true }); } }
// Peso y cuerpo: la gráfica completa, el resumen del periodo, la báscula con cada pesaje y el acceso a cada día
function weightMore(P) {
  const ws = P.weights, m = ws.filter((w) => w.weight_kg != null), a = ws.filter((w) => w.avg7 != null), a0 = a[0], a1 = a[a.length - 1];
  const wks = a0 && a1 ? Math.max(1, (new Date(a1.date) - new Date(a0.date)) / 6048e5) : 1, d = a0 && a1 && a0 !== a1 ? a1.avg7 - a0.avg7 : null;
  const kpi = (l, v, s_) => h("div", { class: "kpi" }, h("div", { class: "l" }, l), h("div", { class: "v num" }, v), h("div", { class: "s" }, s_ || ""));
  const lastW = m.length ? m[m.length - 1].date : todayISO();
  pgSheet("Peso y cuerpo", [
    pgDays("el pesaje, la composición y la gráfica de cada día", () => openDay(lastW, weightSheet)),
    h("div", { class: "kpis k3" },
      kpi("Media 7 días", a1 ? kgf(a1.avg7) + " kg" : "—", d != null ? `${signedKg(d)} kg ${(SR || evoR()).per}` : ""),
      kpi("Ritmo", d != null ? signedKg(d / wks) + " kg" : "—", "por semana"),
      kpi("Pesajes", String(m.length), m.length ? `mín ${kgf(Math.min(...m.map((w) => w.weight_kg)))} · máx ${kgf(Math.max(...m.map((w) => w.weight_kg)))}` : "")),
    h("div", { class: "card panel flat" }, weightChart(ws, P.body, null, null, { onDay: (d2) => openDay(d2, weightSheet) })),
    bodyPanel(P.body || [], ws)], (v) => weightMore(v.progress));
}
// Entreno del periodo
function trainPanel(t) {
  if (!t || !t.sessions) return null;
  const kpi = (l, v, s_) => h("div", { class: "kpi" }, h("div", { class: "l" }, l), h("div", { class: "v num" }, v), h("div", { class: "s" }, s_ || ""));
  return h("div", { class: "card panel" }, pgHead("Entreno", null, () => { location.hash = "#/training"; }),
    h("div", { class: "kpis k3" }, kpi("Entrenos", String(t.sessions), `${fmt(t.per_week, 1)} por semana`), kpi("Tiempo", fmt(t.minutes / 60, 1) + " h", `${fmt(t.minutes / t.sessions)} min de media`),
      kpi("Récords", String(t.prs), t.volume ? `${fmt(t.volume / 1000, 1)} t de volumen` : "")));
}
// Comida y gasto: medias, semanas, cada día y la calibración del gasto
function foodMore(P) {
  const hist = P.history || [], ds = hist.filter((x) => x.status === "cerrado" && x.entries > 0 && x.kcal != null);
  const use = ds.length ? ds : hist.filter((x) => x.entries > 0 && x.kcal);
  const avg = (k) => use.length ? use.reduce((a, x) => a + (x[k] || 0), 0) / use.length : null, tg = P.target || {};
  const kpi = (l, v, s_) => h("div", { class: "kpi" }, h("div", { class: "l" }, l), h("div", { class: "v num" }, v), h("div", { class: "s" }, s_ || ""));
  const last = use.length ? use[use.length - 1].date : todayISO();
  const card = balancePanel(hist, null);
  if (card) card.classList.add("flat");
  pgSheet("Comida y gasto", [
    pgDays("lo que comiste y lo que gastaste cada día", () => openDay(last, (st) => energySheet(st))),
    card,
    // Lo que comes de media al día (los días cerrados), como en los productos: kcal y P/C/G; debajo, cada cosa frente a su objetivo
    (() => { const n = { kcal: avg("kcal"), protein_g: avg("protein_g"), carbs_g: avg("carbs_g"), fat_g: avg("fat_g") };
      const bar = (cls, l, val, goal, u) => h("div", { class: "mbar" }, h("div", { class: "mbar-h" }, h("i", { class: "sw " + cls }), h("span", null, l), h("span", { class: "grow" }),
        h("b", { class: "num" }, val == null ? "—" : fmt(val) + (u || "")), goal ? h("span", { class: "faint num" }, ` / ${fmt(goal)}${u || ""}`) : null),
        h("div", { class: "mbar-t " + cls }, h("i", { style: { width: goal && val != null ? Math.min(100, (100 * val) / goal) + "%" : "0" } }), goal ? h("u") : null));
      return h("div", { class: "card panel flat" }, h("h3", null, "Media al día", h("span", { class: "pgc-sub" }, ` · ${use.length} ${use.length === 1 ? "día" : "días"}${ds.length ? " cerrados" : " con comida"}`)),
        h("div", { class: "mprev mprev1" }, h("div", { class: "mp2" }, h("b", { class: "num" }, v(n, "kcal")), h("span", null, " kcal")), chipsOf(n)),
        h("div", { class: "mbars" }, bar("k", "Energía", n.kcal, tg.kcal, " kcal"), bar("p", "Proteína", n.protein_g, tg.protein_g, " g"), bar("c", "Carbohidratos", n.carbs_g, tg.carbs_g, " g"), bar("g", "Grasas", n.fat_g, tg.fat_mid_g, " g"))); })(),
    h("div", { class: "card panel flat" }, h("h3", null, "Semanas"), weeksTable(P.weeks || [])),
    calPanel(P.calibration),
    h("details", { class: "card panel flat pg-det" }, h("summary", null, "Todos los días"), daysTable(hist))], (v) => foodMore(v.progress));
}
let PG_BUSY = false;  // cargando un periodo: no se puede pedir otro hasta que termina (si no, se pisaban las cargas)
let PG_RELOAD = false;
const PG_CTL = {};
// Ficha «Más» de Evolución. Con `reopen`, lleva arriba ‹ 📅 periodo ›: se mueve solo en ESTA ficha (no cambia Evolución ni
// recalcula lo demás). Al cerrarla y volver a abrirla sale otra vez el periodo elegido fuera. reopen(v) vuelve a pintar la
// misma ficha con los datos (v) del periodo nuevo. SR: el periodo de la ficha abierta (null = el de fuera).
let SR = null;
function pgSheet(title, body, reopen) {
  const R = SR || evoR();
  const go = async (off) => {
    if (PG_BUSY) return; PG_BUSY = true;
    const c0 = PG_CTL[title], b0 = c0 && c0.el.querySelector(".sheet-b"); if (b0) b0.classList.add("pg-loading");
    try {
      const R2 = evoR(R.gran, off), v = await progLoad(R2), c = PG_CTL[title];
      if (!c || !c.el.isConnected) return;  // cerrada mientras cargaba: no se vuelve a abrir
      SR = R2; PG_RELOAD = true; try { await reopen(v); } finally { PG_RELOAD = false; }
    } catch (e) { toast(e.message, { error: true }); } finally { PG_BUSY = false; if (b0) b0.classList.remove("pg-loading"); }
  };
  const parts = [body].flat().filter(Boolean), dd = parts.find((x) => x && x._days), rest = parts.filter((x) => !(x && x._days));
  const dbtn = dd ? pgDaysBtn(dd) : null;
  // Dentro de la ficha no hay «Este mes»: para volver al actual basta cerrarla y abrirla, o el calendario
  const line = reopen ? periodLine(R, { sub: perSub(R), onMove: go, cls: "pg-line", noCur: true, extra: dbtn }) : dbtn ? h("div", { class: "pline pg-line" }, h("span", { class: "grow" }), dbtn) : null;
  const full = [line, ...rest], ex = PG_CTL[title];
  if (PG_RELOAD && ex && ex.el.isConnected) { ex.set(title, full, null, { wide: true }); return ex; }
  return (PG_CTL[title] = sheet(title, full, null, { wide: true, key: "mas:" + title }));
}
async function openStepsDay(d) {
  try { const st = await api("GET", "/api/state?date=" + (d || todayISO())); st._nav = true; stepsStatsSheet(st); } catch (e) { toast(e.message, { error: true }); }
}

// ----------------------------------------------------------- informe en PDF
// Se monta como una página A4 y se guarda con «Imprimir → Guardar como PDF» del navegador (sin librerías).
function reportSheet() {
  let days = 30, mode = "completo";
  const parts = { peso: true, comida: true, pasos: true, entreno: true, supl: true };
  const LBL = { peso: ["Peso y cuerpo", "pesajes, media de 7 días y báscula"], comida: ["Comida", "kcal y macros frente al objetivo"],
    pasos: ["Pasos", "cada día frente a tu meta"], entreno: ["Entreno", "entrenos, calendario y récords"], supl: ["Suplementos", "constancia"] };
  const sh = sheet("Informe PDF", []);
  const draw = () => sh.set("Informe PDF", [
    h("div", { class: "sec-t" }, "Periodo"),
    h("div", { class: "seg full" }, [[7, "7 días"], [30, "30 días"], [90, "90 días"]].map(([d, l]) => h("button", { class: days === d ? "on" : "", onclick: () => { days = d; draw(); } }, l))),
    h("div", { class: "sec-t" }, "Informe"),
    h("div", { class: "seg full" }, [["resumen", "Resumen · 2 hojas"], ["completo", "Completo"]].map(([k, l]) => h("button", { class: mode === k ? "on" : "", onclick: () => { mode = k; draw(); } }, l))),
    h("div", { class: "sec-t" }, "Qué incluir"),
    h("div", { class: "rp-opts" }, Object.entries(LBL).map(([k, [t, d]]) => h("label", { class: "mv-type" },
      h("span", { class: "grow" }, h("b", null, t), h("span", { class: "faint sm" }, d)),
      h("input", { type: "checkbox", class: "mv-sw", checked: parts[k], onchange: (e) => { parts[k] = e.target.checked; } }))))],
    [h("span", { class: "grow" }), h("button", { class: "btn primary lg", onclick: () => { sh.close(); buildReport(days, parts, mode); } }, "Crear informe")]);
  draw();
}
// Informe: dos hojas A4 de verdad (794 × 1123 px), que en pantalla se ven a escala y al imprimir salen tal cual
async function buildReport(days, parts, mode = "completo") {
  const full = mode === "completo";
  toast("Preparando el informe…");
  const to = todayISO(), from = addDays(to, -(days - 1));
  let P, W, SS, ST;
  try {
    [P, W, SS, ST] = await Promise.all([api("GET", `/api/progress?days=${days}&weeks=${Math.ceil(days / 7) + 1}`),
      parts.entreno ? api("GET", `/api/workouts?from=${from}&to=${to}&limit=500`) : null, parts.supl ? api("GET", `/api/supplements/stats?days=${days}`) : null,
      api("GET", "/api/state?date=" + to).catch(() => null)]);
    if (full && !S.catalog) await loadCatalog().catch(() => {});
  } catch (e) { toast(e.message, { error: true }); return; }
  const C = { ink: "#17181a", mut: "#85827a", faint: "#b5b1a8", line: "#ebe8e1", soft: "#f5f3ee", acc: "#1f7a5a", accS: "#e3f0ea", amber: "#d2961f", blue: "#3f6fd8", red: "#c4553d", sand: "#dcd7cc" };
  const user = S.me ? (S.me.nombre || S.me.usuario || "") : "", first = user.trim().split(/\s+/)[0] || "";
  const D = (iso, o = { day: "numeric", month: "short" }) => dateLabel(iso, o).replace(".", "");
  const mean = (xs) => { xs = xs.filter((x) => x != null && !Number.isNaN(x)); return xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null; };
  const esc = (t) => String(t).replace(/&/g, "&amp;").replace(/</g, "&lt;");
  const allDays = []; for (let d = from; d <= to; d = addDays(d, 1)) allDays.push(d);
  const hist = P.history.filter((d) => d.date >= from && d.date <= to), by = Object.fromEntries(hist.map((d) => [d.date, d]));
  const withFood = hist.filter((d) => d.kcal > 0), closedD = withFood.filter((d) => d.status === "cerrado"), logged = closedD.length ? closedD : withFood, okDay = (d) => d && logged.includes(d);
  const ws = P.weights.filter((w) => w.date >= from), wm = ws.filter((w) => w.weight_kg != null), a7 = ws.filter((w) => w.avg7 != null), w0 = a7[0], w1 = a7[a7.length - 1];
  const dW = w0 && w1 && w0 !== w1 ? w1.avg7 - w0.avg7 : null, wks = w0 && w1 ? Math.max(1, (new Date(w1.date) - new Date(w0.date)) / 6048e5) : 1;
  const tg = (ST && ST.target) || P.target || {}, kcalAvg = mean(logged.map((d) => d.kcal)), tgAvg = mean(logged.map((d) => d.target_kcal)) || tg.kcal;
  const mac = (k) => mean(logged.map((d) => d[k])), inGoal = logged.filter((d) => d.target_kcal && Math.abs(d.kcal - d.target_kcal) <= 150).length;
  const goal = P.steps_goal || 8000, stepsD = hist.filter((d) => d.steps != null), stepsAvg = mean(stepsD.map((d) => d.steps)), hitD = stepsD.filter((d) => d.steps >= goal).length;
  const bestSteps = stepsD.reduce((a, d) => (!a || d.steps > a.steps ? d : a), null);
  const wos = ((W && W.workouts) || []).filter((w) => !w.deleted_at && w.date >= from);
  const prs = []; wos.forEach((w) => (w.exercises || []).forEach((e) => (e.prs || []).forEach((k) => prs.push({ date: w.date, name: e.name, k }))));
  const prBy = {}; prs.forEach((r) => { const x = prBy[r.name] = prBy[r.name] || { name: r.name, n: 0, kinds: new Set(), last: r.date }; x.n++; x.kinds.add(r.k); if (r.date > x.last) x.last = r.date; });
  const prTop = Object.values(prBy).sort((a, b) => b.n - a.n || b.last.localeCompare(a.last)).slice(0, 8);
  const suppL = (SS || []).filter((x) => x.supp_when !== "manual" && x.pct30 != null).slice(0, 6);
  const mins = wos.reduce((a, w) => a + (w.duration_min || 0), 0), vol = wos.reduce((a, w) => a + (w.volume_kg || 0), 0);
  // ---- SVG
  const svg = (w, hh, inner) => `<svg viewBox="0 0 ${w} ${hh}" width="${w}" height="${hh}" xmlns="http://www.w3.org/2000/svg" font-family="inherit">${inner}</svg>`;
  const html = (cls, s) => { const e = h("div", { class: cls }); e.innerHTML = s; return e; };
  const spark = (vals, color) => {
    const pts = vals.map((v, i) => [i, v]).filter((p) => p[1] != null); if (pts.length < 2) return "";
    const lo = Math.min(...pts.map((p) => p[1])), hi = Math.max(...pts.map((p) => p[1])), W_ = 120, H_ = 28, n = vals.length;
    const xy = (p) => `${(4 + (W_ - 8) * p[0] / Math.max(1, n - 1)).toFixed(1)},${(4 + (H_ - 8) * (1 - (p[1] - lo) / (hi - lo || 1))).toFixed(1)}`;
    return svg(W_, H_, `<polyline points="${pts.map(xy).join(" ")}" fill="none" stroke="${color}" stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round"/><circle cx="${xy(pts[pts.length - 1]).split(",")[0]}" cy="${xy(pts[pts.length - 1]).split(",")[1]}" r="2.6" fill="${color}"/>`);
  };
  const axisX = (n, x, H_, every) => allDays.map((d, i) => i % every === 0 || i === n - 1 ? `<text x="${x(i).toFixed(1)}" y="${H_ - 3}" font-size="9.5" fill="${C.mut}" text-anchor="${i === 0 ? "start" : i === n - 1 ? "end" : "middle"}">${esc(D(d))}</text>` : "").join("");
  const VW = 698;
  const weightSvg = () => {
    const H_ = 190, L = 34, R = 8, T = 10, B = 20, n = allDays.length, idx = Object.fromEntries(allDays.map((d, i) => [d, i]));
    const vs = ws.flatMap((w) => [w.weight_kg, w.avg7]).filter((v) => v != null); if (vs.length < 2) return null;
    let lo = Math.min(...vs), hi = Math.max(...vs); const pad = Math.max(0.3, (hi - lo) * 0.15); lo -= pad; hi += pad;
    const x = (i) => L + (VW - L - R) * (n === 1 ? 0.5 : i / (n - 1)), y = (v) => T + (H_ - T - B) * (1 - (v - lo) / (hi - lo));
    const step = (hi - lo) > 4 ? 1 : (hi - lo) > 2 ? 0.5 : 0.2; let g = "";
    for (let t = Math.ceil(lo / step) * step; t <= hi; t += step) g += `<line x1="${L}" x2="${VW - R}" y1="${y(t).toFixed(1)}" y2="${y(t).toFixed(1)}" stroke="${C.line}"/><text x="${L - 6}" y="${(y(t) + 3).toFixed(1)}" font-size="9.5" fill="${C.mut}" text-anchor="end">${fmt(t, step < 1 ? 1 : 0)}</text>`;
    const av = a7.filter((w) => idx[w.date] != null).map((w) => [x(idx[w.date]), y(w.avg7)]);
    if (av.length > 1) {
      g += `<path d="M${av[0][0].toFixed(1)} ${H_ - B}L${av.map((p) => p[0].toFixed(1) + " " + p[1].toFixed(1)).join("L")}L${av[av.length - 1][0].toFixed(1)} ${H_ - B}Z" fill="${C.acc}" opacity=".08"/>`;
      g += `<polyline points="${av.map((p) => p.map((v) => v.toFixed(1)).join(",")).join(" ")}" fill="none" stroke="${C.acc}" stroke-width="2.6" stroke-linejoin="round" stroke-linecap="round"/>`;
    }
    for (const w of wm) if (idx[w.date] != null) g += `<circle cx="${x(idx[w.date]).toFixed(1)}" cy="${y(w.weight_kg).toFixed(1)}" r="2.8" fill="#fff" stroke="${C.ink}" stroke-width="1.2"/>`;
    if (w0 && w1 && idx[w1.date] != null) { const p = [x(idx[w1.date]), y(w1.avg7)];
      g += `<circle cx="${p[0].toFixed(1)}" cy="${p[1].toFixed(1)}" r="4.5" fill="${C.acc}" stroke="#fff" stroke-width="2"/><text x="${(p[0] - 8).toFixed(1)}" y="${(p[1] - 10).toFixed(1)}" font-size="11" font-weight="700" fill="${C.acc}" text-anchor="end">${kgf(w1.avg7)} kg</text>`; }
    g += axisX(n, x, H_, Math.ceil(n / 7));
    return html("rx-svg", svg(VW, H_, g));
  };
  const bars = (vals, { H_ = 124, goalV = null, color, zeroBase = true, fmtv = fmt } = {}) => {
    const n = vals.length, nums = vals.filter((v) => v != null); if (!nums.length) return null;
    const L = 42, R = 8, T = 8, B = 20, hi = Math.max(...nums, ...(goalV ? [].concat(goalV).filter((v) => v != null) : [])) * 1.08, w = (VW - L - R) / n;
    const y = (v) => T + (H_ - T - B) * (1 - v / hi), x = (i) => L + w * (i + 0.5); let g = "";
    for (const t of [0, hi / 2, hi]) g += `<line x1="${L}" x2="${VW - R}" y1="${y(t).toFixed(1)}" y2="${y(t).toFixed(1)}" stroke="${C.line}"/><text x="${L - 6}" y="${(y(t) + 3).toFixed(1)}" font-size="9.5" fill="${C.mut}" text-anchor="end">${fmtv(Math.round(t / (hi > 5000 ? 1000 : 100)) * (hi > 5000 ? 1000 : 100))}</text>`;
    vals.forEach((v, i) => { if (v == null) return; const bw = Math.max(2, w * 0.62), top = y(v);
      g += `<rect x="${(x(i) - bw / 2).toFixed(1)}" y="${top.toFixed(1)}" width="${bw.toFixed(1)}" height="${Math.max(1, y(0) - top).toFixed(1)}" rx="${Math.min(3, bw / 2).toFixed(1)}" fill="${typeof color === "function" ? color(v, i) : color}"/>`; });
    if (goalV != null) { const gv = [].concat(goalV); const pts = (gv.length === 1 ? allDays.map(() => gv[0]) : gv).map((v, i) => v == null ? null : `${(L + w * i).toFixed(1)},${y(v).toFixed(1)} ${(L + w * (i + 1)).toFixed(1)},${y(v).toFixed(1)}`).filter(Boolean);
      g += `<polyline points="${pts.join(" ")}" fill="none" stroke="${C.ink}" stroke-width="1.2" stroke-dasharray="4 3" opacity=".7"/>`; }
    g += axisX(n, x, H_, Math.ceil(n / 7));
    return html("rx-svg", svg(VW, H_, g));
  };
  const calendar = () => {
    // Calendario de entrenos: semanas en columnas (lunes arriba); el color, según los minutos
    const byD = {}; wos.forEach((w) => { byD[w.date] = (byD[w.date] || 0) + (w.duration_min || 45); });
    const start = addDays(from, -((new Date(from + "T12:00").getDay() + 6) % 7)), cols = Math.ceil((daysBetween(start, to) + 1) / 7), cs = 13, gp = 3;
    let g = "";
    ["L", "", "X", "", "V", "", "D"].forEach((l, r) => { if (l) g += `<text x="0" y="${r * (cs + gp) + 10}" font-size="8.5" fill="${C.mut}">${l}</text>`; });
    for (let c = 0; c < cols; c++) for (let r = 0; r < 7; r++) { const d = addDays(start, c * 7 + r); if (d > to) continue;
      const inR = d >= from, m = byD[d], fill = !inR ? "transparent" : m ? (m >= 75 ? C.acc : m >= 40 ? "#4f9a7c" : "#9fcdb9") : C.soft;
      g += `<rect x="${14 + c * (cs + gp)}" y="${r * (cs + gp)}" width="${cs}" height="${cs}" rx="3.5" fill="${fill}"/>`; }
    return html("rx-cal", svg(14 + cols * (cs + gp), 7 * (cs + gp), g));
  };
  // ---- piezas
  const kpi = (lbl, val, unit, sub, tone, sp) => h("div", { class: "rx-kpi" }, h("span", { class: "rx-kl" }, lbl), h("div", { class: "rx-kv" }, h("b", null, val), unit ? h("small", null, unit) : null),
    sub ? h("span", { class: "rx-ks" + (tone ? " " + tone : "") }, sub) : null, sp ? html("rx-sp", sp) : null);
  const sec = (title, sub, ...kids) => h("section", { class: "rx-sec" }, h("div", { class: "rx-sh" }, h("h2", null, title), sub ? h("span", null, sub) : null), ...kids.flat().filter(Boolean));
  const stat = (l, v) => h("div", { class: "rx-st" }, h("span", null, l), h("b", null, v));
  const empty = (t) => h("div", { class: "rx-empty" }, t);
  const hl = [
    dW != null ? ["acc", Math.abs(dW) < 0.25 ? `Peso estable: la media de 7 días pasa de ${kgf(w0.avg7)} a ${kgf(w1.avg7)} kg.` : `El peso medio ha ${dW < 0 ? "bajado" : "subido"} ${fmt(Math.abs(dW), 1)} kg (${kgf(w0.avg7)} → ${kgf(w1.avg7)} kg), ${fmt(Math.abs(dW) / wks, 2)} kg por semana.`] : null,
    kcalAvg != null ? ["amber", `${fmt(kcalAvg)} kcal de media${tgAvg ? `, ${Math.abs(kcalAvg - tgAvg) <= 50 ? "en el objetivo" : fmt(Math.abs(kcalAvg - tgAvg)) + (kcalAvg > tgAvg ? " por encima" : " por debajo") + " del objetivo"}` : ""}; ${inGoal} de ${logged.length} días dentro de ±150 kcal.`] : null,
    mac("protein_g") != null ? ["blue", `Proteína: ${fmt(mac("protein_g"))} g al día${tg.protein_g ? ` (${Math.round(100 * mac("protein_g") / tg.protein_g)} % del objetivo de ${fmt(tg.protein_g)} g)` : ""}.`] : null,
    stepsD.length ? ["sand", `${fmt(stepsAvg)} pasos al día; meta cumplida ${hitD} de ${stepsD.length} días${bestSteps ? `. Mejor día: ${D(bestSteps.date, { day: "numeric", month: "long" })}, ${fmt(bestSteps.steps)}` : ""}.`] : null,
    wos.length ? ["red", `${wos.length} entrenos (${fmt(wos.length * 7 / days, 1)} por semana)${prs.length ? `, ${prs.length} récords${prTop[0] ? `; destacan ${prTop.slice(0, 2).map((r) => r.name).join(" y ")}` : ""}` : ""}.`] : null,
  ].filter(Boolean);
  const head = h("header", { class: "rx-head" },
    h("div", { class: "rx-brand" }, h("i", null), "Salud", h("span", null, "Informe")),
    h("div", { class: "rx-title" }, h("h1", null, first || "Tu informe"), h("p", null, `${D(from, { day: "numeric", month: "long" })} – ${D(to, { day: "numeric", month: "long", year: "numeric" })} · ${days} días`)));
  const tone = (good) => good == null ? "" : good ? "up" : "down";
  const kpis = h("div", { class: "rx-kpis" },
    kpi("Peso medio", w1 ? kgf(w1.avg7) : "—", "kg", dW != null ? `${signedKg(dW)} kg en el periodo` : "", "", parts.peso ? spark(a7.map((w) => w.avg7), C.acc) : ""),
    kpi("Comida", kcalAvg != null ? fmt(kcalAvg) : "—", "kcal/día", tgAvg ? `objetivo ${fmt(tgAvg)}` : "", "", spark(allDays.map((d) => okDay(by[d]) ? by[d].kcal : null), C.amber)),
    kpi("Pasos", stepsAvg != null ? fmt(stepsAvg) : "—", "al día", stepsD.length ? `meta ${hitD} de ${stepsD.length} días` : "", stepsD.length ? tone(hitD / stepsD.length >= 0.5) : "", spark(allDays.map((d) => by[d] ? by[d].steps : null), "#c9a24a")),
    kpi("Entreno", String(wos.length), wos.length === 1 ? "entreno" : "entrenos", wos.length ? `${fmt(mins / 60, 1)} h · ${prs.length} récords` : "", "", ""));
  const hlBox = hl.length ? h("div", { class: "rx-hl" }, h("div", { class: "rx-h3" }, "Lo más destacado"), h("ul", null, hl.map(([c, t]) => h("li", { class: "c-" + c }, t)))) : null;
  const bodyRow = (() => { const bs = (P.body || []).filter((b) => b.date >= from && b.fat_pct != null).sort((a, b) => a.date.localeCompare(b.date)); if (!bs.length) return null;
    const a = bs[0], b = bs[bs.length - 1];
    return [stat("Grasa (báscula)", fmt(b.fat_pct, 1) + " %" + (bs.length > 1 ? ` (${signed(b.fat_pct - a.fat_pct, 1)})` : "")), b.muscle_kg != null ? stat("Masa muscular", fmt(b.muscle_kg, 1) + " kg") : null]; })();
  const pesoSec = parts.peso ? sec("Peso", "pesajes y media de 7 días", weightSvg() || empty("Sin pesajes suficientes en este periodo."),
    h("div", { class: "rx-stats" }, stat("Inicio", w0 ? kgf(w0.avg7) + " kg" : "—"), stat("Final", w1 ? kgf(w1.avg7) + " kg" : "—"), stat("Ritmo", dW != null ? signedKg(dW / wks) + " kg/sem" : "—"),
      stat("Pesajes", String(wm.length)), bodyRow)) : null;
  const macroBar = (k, l, col, target) => { const v = mac(k), pc = v != null && target ? Math.min(1.25, v / target) : null;
    return h("div", { class: "rx-mb" }, h("div", { class: "rx-mbh" }, h("span", null, h("i", { style: { background: col } }), l), h("b", null, v != null ? fmt(v) + " g" : "—", target ? h("small", null, " / " + fmt(target) + " g") : null)),
      h("div", { class: "rx-mbt" }, pc != null ? h("i", { style: { width: Math.min(100, pc * 80) + "%", background: col } }) : null, target ? h("u", { style: { left: "80%" } }) : null)); };
  const comidaSec = parts.comida ? sec("Comida", "kcal de cada día · discontinua: objetivo",
    bars(allDays.map((d) => okDay(by[d]) ? by[d].kcal : null), { goalV: allDays.map((d) => by[d] && by[d].target_kcal), color: (v, i) => { const t = by[allDays[i]] && by[allDays[i]].target_kcal; return !t || Math.abs(v - t) <= 150 ? C.acc : v > t ? C.amber : C.blue; } }) || empty("Sin días con comida en este periodo."),
    h("div", { class: "rx-legend" }, h("span", null, h("i", { style: { background: C.acc } }), "En objetivo (±150)"), h("span", null, h("i", { style: { background: C.amber } }), "Por encima"), h("span", null, h("i", { style: { background: C.blue } }), "Por debajo")),
    h("div", { class: "rx-macros" }, macroBar("protein_g", "Proteína", C.blue, tg.protein_g), macroBar("carbs_g", "Carbohidratos", C.amber, tg.carbs_g), macroBar("fat_g", "Grasas", C.red, tg.fat_mid_g)),
    h("div", { class: "rx-note" }, `Medias de ${logged.length} ${logged.length === 1 ? "día" : "días"} ${closedD.length ? "cerrados" : "con comida"}` + (() => { const ap = logged.reduce((a, d) => a + (d.approx_kcal || 0), 0), t = logged.reduce((a, d) => a + (d.kcal || 0), 0); return t ? ` · ${Math.round(100 * ap / t)} % aproximado (comidas fuera o sin etiqueta)` : ""; })())) : null;
  const pasosSec = parts.pasos ? sec("Pasos", `meta ${fmt(goal)} al día`,
    bars(allDays.map((d) => by[d] ? by[d].steps : null), { H_: 112, goalV: [goal], color: (v) => v >= goal ? C.acc : C.sand }) || empty("Sin pasos en este periodo."),
    stepsD.length ? h("div", { class: "rx-stats" }, stat("Media", fmt(stepsAvg)), stat("Meta cumplida", `${hitD} de ${stepsD.length}`), stat("Mejor día", bestSteps ? `${fmt(bestSteps.steps)} · ${D(bestSteps.date)}` : "—"), stat("Total", fmt(stepsD.reduce((a, d) => a + d.steps, 0)))) : null) : null;
  const entrenoSec = parts.entreno ? sec("Entreno", wos.length ? `${wos.length} entrenos` : "",
    wos.length ? h("div", { class: "rx-tr" }, calendar(),
      h("div", { class: "rx-trs" }, stat("Por semana", fmt(wos.length * 7 / days, 1)), stat("Tiempo", fmt(mins / 60, 1) + " h"), stat("Volumen", fmt(vol / 1000, 1) + " t"), stat("Récords", String(prs.length)))) : empty("Sin entrenos en este periodo."),
    prTop.length ? h("div", { class: "rx-prs" }, h("div", { class: "rx-h3" }, "Récords"), h("ol", null, prTop.map((r) => h("li", null, h("span", null, r.name),
      h("b", null, [...r.kinds].map((k) => (typeof PR_SHORT !== "undefined" && PR_SHORT[k]) || k).join(" · ")), h("em", null, D(r.last)))))) : null) : null;
  const suplSec = parts.supl && suppL.length ? sec("Suplementos", "% de los días que tocaba",
    h("div", { class: "rx-supl" }, suppL.map((x) => h("div", { class: "rx-sp1" }, h("span", null, x.name),
      h("div", { class: "rx-strip" }, x.days.filter((c) => c.date >= from).map((c) => h("i", { class: "s-" + c.s }))),
      h("b", { class: x.pct30 >= 85 ? "good" : x.pct30 >= 60 ? "mid" : "low" }, x.pct30 + " %"))))) : null;
  const foot = (n, tot) => h("footer", { class: "rx-foot" }, h("span", null, `${first ? first + " · " : ""}Salud · ${D(to, { day: "numeric", month: "long", year: "numeric" })}`), h("span", null, `${n} / ${tot}`));
  // ---- Informe completo: lo mismo y además tablas y estadísticas
  const tbl = (cols, rows, cls) => h("table", { class: "rx-t" + (cls ? " " + cls : "") }, h("tr", null, cols.map(([l, r]) => h("th", { class: r ? "r" : "" }, l))),
    rows.map((rw) => h("tr", null, rw.map((v, i) => h("td", { class: cols[i][1] ? "r" : "" }, v == null || v === "" ? "—" : v)))));
  const xtra = [];
  if (full) {
    // Días destacados
    const maxBy = (L, k) => L.filter((d) => d[k] != null).reduce((a, d) => (!a || d[k] > a[k] ? d : a), null);
    const minBy = (L, k) => L.filter((d) => d[k] != null).reduce((a, d) => (!a || d[k] < a[k] ? d : a), null);
    const tdeeD = logged.filter((d) => d.tdee_complete);
    const card = (l, v, d_) => h("div", { class: "rx-dd" }, h("span", null, l), h("b", null, v), h("em", null, d_ ? D(d_.date, { weekday: "short", day: "numeric", month: "short" }) : ""));
    const pMax = maxBy(logged, "protein_g"), kMax = maxBy(logged, "kcal"), bMin = minBy(tdeeD, "balance"), sMax = maxBy(stepsD, "steps"), wMin = wm.length ? wm.reduce((a, w) => (!a || w.weight_kg < a.weight_kg ? w : a), null) : null;
    const dd = [kMax && card("Más kcal", fmt(kMax.kcal) + " kcal", kMax), pMax && card("Más proteína", fmt(pMax.protein_g) + " g", pMax), bMin && card("Mayor déficit", signed(Math.round(bMin.balance)) + " kcal", bMin),
      sMax && card("Más pasos", fmt(sMax.steps), sMax), wMin && card("Peso más bajo", kgf(wMin.weight_kg) + " kg", wMin)].filter(Boolean);
    if (dd.length) xtra.push(sec("Días destacados", "", h("div", { class: "rx-dds" }, dd)));
    // Semanas
    const wk = (P.weeks || []).filter((w) => addDays(w.week, 6) >= from && w.week <= to);
    if (wk.length) xtra.push(sec("Semana a semana", "medias de cada semana",
      tbl([["Semana"], ["Días", 1], ["kcal", 1], ["Prot.", 1], ["Carb.", 1], ["Grasa", 1], ["Peso", 1], ["Δ", 1], ["Pasos", 1], ["Gasto", 1], ["Balance", 1]],
        wk.map((w) => [D(w.week), `${w.days_logged}/${w.days}`, w.kcal ? fmt(w.kcal) : null, w.kcal ? fmt(w.protein_g) : null, w.kcal ? fmt(w.carbs_g) : null, w.kcal ? fmt(w.fat_g) : null,
          w.weight != null ? kgf(w.weight) : null, w.weight_delta != null ? signedKg(w.weight_delta) : null, w.steps != null ? fmt(w.steps) : null, w.tdee != null ? fmt(w.tdee) : null, w.kcal && w.balance != null ? signed(Math.round(w.balance)) : null]))));
    // Pasos por día de la semana
    if (stepsD.length >= 7) {
      const LD = ["Lun", "Mar", "Mié", "Jue", "Vie", "Sáb", "Dom"], acc = LD.map(() => []);
      stepsD.forEach((d) => acc[(new Date(d.date + "T12:00").getDay() + 6) % 7].push(d.steps));
      const av = acc.map((a) => a.length ? a.reduce((x, y) => x + y, 0) / a.length : null), mx = Math.max(1, ...av.filter((v) => v != null));
      xtra.push(sec("Pasos por día de la semana", "media", h("div", { class: "rx-dow" }, LD.map((l, i) => h("div", null, h("div", { class: "rx-dowb" }, h("i", { style: { height: (av[i] ? 100 * av[i] / mx : 0) + "%", background: av[i] >= goal ? C.acc : C.sand } })),
        h("b", null, av[i] != null ? fmt(av[i] / 1000, 1) + "k" : "—"), h("span", null, l))))));
    }
    // Entreno: series por grupo y sesiones
    if (wos.length) {
      const G = {}; wos.forEach((w) => (w.exercises || []).forEach((e) => { const g = (typeof exGroup === "function" && exGroup(e.name)) || "Otros"; G[g] = (G[g] || 0) + (e.sets || []).filter((s_) => s_.type !== "calentamiento").length; }));
      const gl = Object.entries(G).filter(([, n]) => n).sort((a, b) => b[1] - a[1]), gm = Math.max(1, ...gl.map((x) => x[1]));
      const gbars = h("div", { class: "rx-gb" }, gl.map(([g, n]) => h("div", null, h("span", null, g),
        h("div", { class: "rx-gbt" }, h("i", { style: { width: 100 * n / gm + "%", background: `hsl(${(typeof GROUP_HUE !== "undefined" && GROUP_HUE[g]) || 0} 45% 52%)` } })), h("b", null, String(n)), h("em", null, fmt(n * 7 / days, 1) + "/sem"))));
      // El mapa de músculos (series por semana: verde = 10–20) al lado de las barras
      const bmap = typeof bodyMap === "function" ? bodyMap(Object.fromEntries(gl.map(([g, n]) => [g, n * 7 / days])), {}, { w: 70, static: true }) : null;
      xtra.push(sec("Músculos trabajados", "series efectivas en el periodo · por semana", h("div", { class: "rx-mu" }, bmap, gbars)));
      const L = wos.slice().sort((a, b) => b.date.localeCompare(a.date)).slice(0, 18).reverse();
      xtra.push(sec("Entrenos", wos.length > 18 ? `las últimas 18 de ${wos.length}` : "",
        tbl([["Día"], ["Entreno"], ["Min", 1], ["Series", 1], ["Volumen", 1], ["Récords", 1]],
          L.map((w) => [D(w.date, { weekday: "short", day: "numeric", month: "short" }), w.title || w.activity_type, w.duration_min ? fmt(w.duration_min) : null, String(w.sets_count || 0), w.volume_kg ? fmt(w.volume_kg) + " kg" : null, w.prs_count ? String(w.prs_count) : ""]))));
    }
    // Báscula
    const bs = (P.body || []).filter((b) => b.date >= from).sort((a, b) => (b.date + (b.time || "")).localeCompare(a.date + (a.time || ""))).slice(0, 10);
    if (bs.length) xtra.push(sec("Báscula", "últimas mediciones · bioimpedancia, orientativa",
      tbl([["Fecha"], ["Peso", 1], ["Grasa", 1], ["Músculo", 1], ["Agua", 1], ["Visceral", 1], ["IMC", 1]],
        bs.map((b) => [D(b.date) + (b.time ? " · " + b.time : ""), b.weight_kg != null ? kgf(b.weight_kg) : null, b.fat_pct != null ? fmt(b.fat_pct, 1) + " %" : null,
          bodyVal(b, "muscle_kg") != null ? fmt(bodyVal(b, "muscle_kg"), 1) : null, b.water_pct != null ? fmt(b.water_pct, 1) + " %" : null, b.visceral_fat != null ? fmt(b.visceral_fat) : null, b.bmi != null ? fmt(b.bmi, 1) : null]))));
    // Lo que más apuntas
    const top = ((S.catalog && S.catalog.foods) || []).filter((f) => f.uses_60d > 0 && !/suplement/i.test(f.category || "")).sort((a, b) => b.uses_60d - a.uses_60d).slice(0, 10);
    if (top.length) xtra.push(sec("Lo que más apuntas", "últimos 60 días", h("ol", { class: "rx-top" }, top.map((f) => h("li", null, h("span", null, dname(f)), h("b", null, f.uses_60d + (f.uses_60d === 1 ? " vez" : " veces")))))));
    // Calibración del gasto
    const cal = P.calibration;
    if (cal && cal.ready) { const ap = cal.applied || {};
      xtra.push(sec("Gasto", "cómo se calcula y cómo se ajusta", h("div", { class: "rx-stats" },
        stat("Mantenimiento observado", cal.observed_maintenance != null ? fmt(cal.observed_maintenance) + " kcal" : "—"), stat("Modelo", cal.model_tdee_avg != null ? fmt(cal.model_tdee_avg) + " kcal" : "—"),
        stat("Ajuste de la base", signed(ap.cal_ajuste_kcal || 0) + " kcal/día"), stat("Pasos", "× " + fmt(ap.cal_pasos_factor || 1, 2)), stat("Entrenos", "× " + fmt(ap.cal_ejercicio_factor || 1, 2))),
        )); }
  }
  // Paginación: las secciones van llenando hojas A4; la que no cabe pasa a la siguiente hoja
  const flow = [head, kpis, hlBox, pesoSec, comidaSec, pasosSec, entrenoSec, suplSec, ...xtra, h("div", { class: "rx-note rx-disc" }, "El gasto y el balance son estimaciones; la composición corporal por bioimpedancia es orientativa.")].filter(Boolean);
  const newPage = () => { const pg_ = h("div", { class: "rx-page" }, h("div", { class: "rx-body" }), foot(0, 0)); pages.append(pg_); return pg_; };
  // ---- vista previa (a escala) y descarga
  const prevTitle = document.title;
  const pages = h("div", { class: "rx-pages" });
  const fit = () => { const k = Math.min(1, (window.innerWidth - 24) / 794); pages.style.setProperty("--k", k); };
  const close = () => { ov.remove(); document.body.classList.remove("rp-on"); document.title = prevTitle; window.removeEventListener("resize", fit); };
  const ov = h("div", { id: "report-view" },
    h("div", { class: "rx-bar" }, h("button", { class: "icon-btn round", "aria-label": "Cerrar", onclick: close }, icon("x")),
      h("div", { class: "grow rx-bt" }, h("b", null, "Informe"), h("span", null, `${D(from)} – ${D(to)}`)),
      h("button", { class: "btn primary", onclick: () => { document.title = `Informe Salud${first ? " " + first : ""} ${from} a ${to}`; window.print(); } }, icon("out"), "Descargar PDF")),
    pages);
  document.body.append(ov); document.body.classList.add("rp-on");
  pages.style.setProperty("--k", 1);
  let cur = newPage();
  for (const el of flow) {
    const body = cur.querySelector(".rx-body"); body.append(el);
    if (body.scrollHeight > body.clientHeight + 1 && body.children.length > 1) { el.remove(); cur = newPage(); cur.querySelector(".rx-body").append(el); }
  }
  const all = [...pages.children]; all.forEach((pg_, i) => pg_.querySelector(".rx-foot").replaceWith(foot(i + 1, all.length)));
  fit(); window.addEventListener("resize", fit);
}

function weightChart(ws, bodies, sel, next, o = {}) {
  // o.simple: solo pesajes y media de 7 días (Evolución); o.onDay(fecha): tocar un día abre su ficha
  if (next != null && ws.length) ws = [...ws, { date: addDays(ws[ws.length - 1].date, 1), next }];
  const first = ws.findIndex((w) => w.weight_kg != null || w.avg7 != null);
  if (first > 0) ws = ws.slice(Math.min(first, ws.length - 2));  // sin días vacíos delante: la gráfica empieza en el primer pesaje
  const pts = ws.filter((w) => w.weight_kg != null || w.avg7 != null);
  if (!pts.length) return h("div", { class: "muted", style: { padding: "30px 0", textAlign: "center" } }, "Aún no hay pesajes. Registra el peso cada mañana en Hoy.");
  const W = Math.max(300, Math.min(900, ($("#view") ? $("#view").clientWidth : 900) - 34)), H = 220, L = 40, R = 10, T = 10, B = 24;
  // Eje de tiempo real: cada día se sitúa a las 8:00 y cada pesaje a su hora (el peso del día, grande; los demás, pequeños y en gris)
  const idx = Object.fromEntries(ws.map((w, i) => [w.date, i])), mins = (t) => t ? +t.slice(0, 2) * 60 + +t.slice(3, 5) : 480;
  const byT = [...(bodies || [])].filter((b) => b.weight_kg != null).sort((a, b) => (a.date + (a.time || "")).localeCompare(b.date + (b.time || "")));
  const mainOf = (w) => w.weight_kg == null ? null : byT.find((b) => b.date === w.date && Math.abs(b.weight_kg - w.weight_kg) < 0.05) || null;
  const others = o.simple ? [] : byT.filter((b) => idx[b.date] != null && b !== mainOf(ws[idx[b.date]]));
  const vals = pts.flatMap((p) => [p.weight_kg, p.avg7, p.interp]).concat(next != null ? [next] : [], others.map((b) => b.weight_kg)).filter((x) => x != null);
  // Eje Y ajustado a los datos: la variación ocupa la mayor parte del alto (mínimo 0,6 kg de margen para no exagerar el ruido)
  let lo = Math.min(...vals), hi = Math.max(...vals); const span = Math.max(hi - lo, 0.6), pad = span * 0.25, mid = (hi + lo) / 2;
  lo = mid - span / 2 - pad; hi = mid + span / 2 + pad;
  // Medio día de margen a cada lado: el primer y el último punto no quedan pegados al borde
  const n = ws.length, x = (i) => L + ((i + 0.5) * (W - L - R)) / n, y = (val) => T + ((hi - val) * (H - T - B)) / (hi - lo);
  const dayW = (W - L - R) / n, xt = (i, t) => x(i) + dayW * ((mins(t) - 480) / 1440);
  const xw = (i) => { const w = ws[i]; if (w.weight_kg == null) return x(i); const m = mainOf(w); return m ? xt(i, m.time) : x(i); };
  const NS = "http://www.w3.org/2000/svg", el = (t, a) => { const e = document.createElementNS(NS, t); for (const k in a) e.setAttribute(k, a[k]); return e; };
  const svg = el("svg", { viewBox: `0 0 ${W} ${H}`, class: "chart", preserveAspectRatio: "none" });
  const rg = hi - lo, step = rg > 12 ? 2 : rg > 6 ? 1 : rg > 2.5 ? 0.5 : 0.2, nd = step < 1 ? 1 : 0;
  for (let g = Math.ceil(lo / step) * step; g <= hi; g += step) {
    svg.append(el("line", { x1: L, x2: W - R, y1: y(g), y2: y(g), class: "grid" }));
    const t = el("text", { x: L - 6, y: y(g) + 4, "text-anchor": "end", class: "axis" }); t.textContent = fmt(g, nd); svg.append(t);
  }
  const ticks = Math.min(W < 500 ? 4 : 6, n); for (let k = 0; k < ticks; k++) { const i = Math.round((k * (n - 1)) / Math.max(1, ticks - 1)); const t = el("text", { x: x(i), y: H - 6, "text-anchor": k === 0 ? "start" : k === ticks - 1 ? "end" : "middle", class: "axis" }); t.textContent = dateLabel(ws[i].date, { day: "numeric", month: "short" }); svg.append(t); }
  // Curva de peso: pesajes unidos; los días sin pesaje entre dos pesajes se interpolan en línea recta.
  // (en la versión sencilla, solo entre el primer y el último pesaje: sin estimados por delante ni por detrás)
  const wi = ws.map((w, i) => w.weight_kg != null ? i : -1).filter((i) => i >= 0), i0 = o.simple ? wi[0] : 0, i1 = o.simple ? wi[wi.length - 1] : n;
  let dc = ""; ws.forEach((w, i) => { const v = w.weight_kg ?? w.interp; if (v != null && i >= i0 && i <= i1) dc += (dc ? "L" : "M") + xw(i).toFixed(1) + " " + y(v).toFixed(1); });
  if (dc) svg.append(el("path", { d: dc, class: "wline", "vector-effect": "non-scaling-stroke" }));
  let d = ""; ws.forEach((w, i) => { if (w.avg7 != null) d += (d ? "L" : "M") + x(i).toFixed(1) + " " + y(w.avg7).toFixed(1); });
  if (d) svg.append(el("path", { d, class: "avg", "vector-effect": "non-scaling-stroke" }));
  // Lo esperado por el modelo (lo que comes − lo que gastas): se corta donde falta la comida de algún día
  let de = "", prevE = false; ws.forEach((w, i) => { if (w.expected != null && w.expected >= lo && w.expected <= hi) { de += (prevE ? "L" : "M") + x(i).toFixed(1) + " " + y(w.expected).toFixed(1); prevE = true; } else prevE = false; });
  if (de && !o.simple) svg.append(el("path", { d: de, class: "exp", "vector-effect": "non-scaling-stroke" }));
  ws.forEach((w, i) => {
    const v = w.weight_kg ?? w.interp; if (v == null || (o.simple && w.weight_kg == null)) return;
    svg.append(el("circle", { cx: xw(i), cy: y(v), r: w.weight_kg != null ? 3.2 : 2, class: w.weight_kg != null ? "pt" : "ipt" }));
  });
  for (const b of others) svg.append(el("circle", { cx: xt(idx[b.date], b.time), cy: y(b.weight_kg), r: 2.2, class: "opt" }));
  // Previsto de mañana: punto hueco unido con discontinua al último valor
  const ni = ws.findIndex((w) => w.next != null);
  if (ni > 0) { const pv = ws[ni - 1].weight_kg ?? ws[ni - 1].interp;
    if (pv != null) svg.append(el("line", { x1: xw(ni - 1), y1: y(pv), x2: x(ni), y2: y(ws[ni].next), class: "wnext-l", "vector-effect": "non-scaling-stroke" }));
    svg.append(el("circle", { cx: x(ni), cy: y(ws[ni].next), r: 4, class: "wnext-pt" })); }
  // El día que se está mirando: punto grande con aro
  const si = sel ? ws.findIndex((w) => w.date === sel) : -1, sv = si >= 0 ? ws[si].weight_kg ?? ws[si].interp : null;
  if (sv != null) { svg.append(el("circle", { cx: xw(si), cy: y(sv), r: 11, class: "sel-ring" })); svg.append(el("circle", { cx: xw(si), cy: y(sv), r: 6, class: "sel-pt" + (ws[si].weight_kg == null ? " est" : "") })); }
  // Al pasar el ratón (o el dedo): línea vertical y los datos de ese día
  const vline = el("line", { y1: T, y2: H - B, class: "hov hidden" }); svg.append(vline);
  const hov = el("circle", { r: 5.5, class: "hov-pt hidden" }); svg.append(hov);
  const box = h("div", { class: "wc" }, svg), tip_ = h("div", { class: "wc-tip hidden" }); box.append(tip_);
  box.append(o.simple ? h("div", { class: "wc-leg" }, h("span", null, h("i", { class: "sw pt" }), "Pesaje"), h("span", null, h("i", { class: "sw avg" }), "Media 7 días"), null)
    : h("div", { class: "wc-leg" }, h("span", null, h("i", { class: "sw pt" }), "Pesaje"), h("span", null, h("i", { class: "sw ipt" }), "Estimado"),
    h("span", null, h("i", { class: "sw opt" }), "No cuenta"), h("span", null, h("i", { class: "sw avg" }), "Media 7 días"), h("span", null, h("i", { class: "sw exp" }), "Esperado")));
  let hideT = null, lastDay = null;
  // Puntos de la gráfica (cada uno a su hora): al pasar el ratón o el dedo se elige el más cercano
  const P = [];
  ws.forEach((w, i) => {
    if (w.weight_kg != null) { const m = mainOf(w); P.push({ i, px: xw(i), v: w.weight_kg, t: m && m.time, k: "main" }); }
    else if (w.interp != null) P.push({ i, px: x(i), v: w.interp, k: "est" });
  });
  for (const b of others) P.push({ i: idx[b.date], px: xt(idx[b.date], b.time), v: b.weight_kg, t: b.time, k: "other" });
  const move = (ev) => {
    const r = svg.getBoundingClientRect(), cx = (ev.clientX - r.left) / r.width * W, cy = (ev.clientY - r.top) / r.height * H;
    if (!P.length) return;
    const p = P.reduce((best, q) => { const d = Math.abs(q.px - cx) * 3 + Math.abs(y(q.v) - cy); return !best || d < best.d ? { ...q, d } : best; }, null);
    const w = ws[p.i];
    vline.setAttribute("x1", p.px); vline.setAttribute("x2", p.px); vline.classList.remove("hidden");
    hov.setAttribute("cx", p.px); hov.setAttribute("cy", y(p.v)); hov.classList.remove("hidden");
    tip_.replaceChildren(...[h("b", null, dateLabel(w.date, { weekday: "short", day: "numeric", month: "short" }) + (p.t ? " · " + p.t : "")),
      h("div", null, h("i", { class: "sw " + { main: "pt", est: "ipt", other: "opt" }[p.k] }), { main: "Peso del día ", est: "Estimado (sin pesaje) ", other: "Otro pesaje " }[p.k], h("b", { class: "num" }, kgf(p.v) + " kg")),
      p.k === "other" ? h("div", { class: "faint" }, "No cuenta para la tendencia") : null,
      p.k !== "other" && w.avg7 != null ? h("div", null, h("i", { class: "sw avg" }), "Media 7 días ", h("b", { class: "num" }, kgf(w.avg7))) : null,
      p.k !== "other" && w.expected != null && !o.simple ? h("div", null, h("i", { class: "sw exp" }), "Esperado ", h("b", { class: "num" }, fmt(w.expected, 1))) : null].filter(Boolean));
    lastDay = w.date;
    tip_.classList.remove("hidden");
    const px = (p.px / W) * r.width; tip_.style.left = Math.min(Math.max(px, 70), r.width - 70) + "px";
  };
  const leave = () => { clearTimeout(hideT); vline.classList.add("hidden"); hov.classList.add("hidden"); tip_.classList.add("hidden"); };
  // Ratón: se ve mientras está encima. Dedo: al tocar (deslizando de lado se mueve); al soltar se quita.
  svg.addEventListener("pointermove", (e) => { if (e.pointerType === "mouse") move(e); });
  svg.addEventListener("pointerleave", (e) => { if (e.pointerType === "mouse") leave(); });
  touchHold(svg, (e) => { clearTimeout(hideT); move(e); }, leave);
  if (o.onDay) { // un toque corto (o clic) abre ese día; mantener y deslizar solo enseña los datos
    let t0 = 0, x0 = 0; svg.style.cursor = "pointer";
    svg.addEventListener("pointerdown", (e) => { t0 = Date.now(); x0 = e.clientX; move(e); });
    svg.addEventListener("pointerup", (e) => { if (Date.now() - t0 < 350 && Math.abs(e.clientX - x0) < 10 && lastDay) { leave(); o.onDay(lastDay); } });
  }
  window.addEventListener("scroll", leave, { passive: true, capture: true });
  return box;
}

// Pasos en Progreso: un día por barra (los días sin datos quedan en hueco), la línea del objetivo y lo básico
// Frente a tu objetivo (Progreso): por cada día cerrado, cuánto te pasaste (barra hacia arriba) o te quedaste corto (hacia abajo)
// Comida frente al objetivo, cada día: kcal o cada macro (se elige arriba); en objetivo = dentro del margen
const BAL_K = [["kcal", "kcal", 150, " kcal", "target_kcal"], ["protein_g", "Proteína", 10, " g", "target_protein_g"], ["carbs_g", "Carbos", 25, " g", "target_carbs_g"], ["fat_g", "Grasas", 8, " g", "target_fat_g"]];
function balancePanel(hist, P) {
  const all = (hist || []).filter((x) => x.status === "cerrado" && x.entries > 0 && x.kcal != null && x.target_kcal);
  if (!all.length) return null;
  const card = h("div", { class: "card panel" });
  const draw = () => {
    const [k, kl, tol, u, tk] = BAL_K.find((x) => x[0] === (S.balK || "kcal"));
    const ds = all.filter((x) => x[k] != null && x[tk] != null);
    const dif = (x) => x[k] - x[tk], by = Object.fromEntries(ds.map((x) => [x.date, x]));
    // Desde el primer día cerrado (mínimo 14 días, máximo el rango elegido) para que las barras no queden finísimas
    const first = all[0].date, span0 = Math.round((new Date(todayISO()) - new Date(first)) / 864e5) + 1;
    const R_ = SR || evoR(), e0 = R_.gran === "todo" ? todayISO() : R_.end, a0 = daysBetween(R_.from, e0) > 365 ? addDays(e0, -365) : R_.from;
    const n = daysBetween(a0, e0) + 1, end = e0, days = Array.from({ length: n }, (_, i) => addDays(a0, i));
    const up = Math.max(tol, ...ds.map(dif)), dn = Math.max(tol, ...ds.map((x) => -dif(x))), span = up + dn;
    const avg = ds.length ? ds.reduce((a, x) => a + dif(x), 0) / ds.length : 0, ok = ds.filter((x) => Math.abs(dif(x)) <= tol).length, sum = ds.reduce((a, x) => a + dif(x), 0);
    const kpi = (l, v_, s_) => h("div", { class: "kpi" }, h("div", { class: "l" }, l), h("div", { class: "v num" }, v_), h("div", { class: "s" }, s_ || ""));
    const seg = h("div", { class: "seg sm bal-seg" }, BAL_K.map(([kk, l]) => h("button", { class: kk === k ? "on" : "", onclick: () => { S.balK = kk; draw(); } }, l)));
    card.className = "card panel bal-" + k.replace("_g", "");
    card.replaceChildren(P ? pgHead("Comida", "frente a tu objetivo", () => foodMore(P)) : pgHead("Frente a tu objetivo", "de más o de menos cada día"), seg,
      h("div", { class: "kpis k3" },
        kpi("Media", signed(Math.round(avg)), u.trim() + " al día"),
        kpi("En objetivo", `${ok} de ${ds.length}`, "días"),
        kpi("Acumulado", signed(Math.round(sum)), u.trim())),
      h("div", { class: "bal-bars" }, h("i", { class: "zero", style: { top: (100 * up) / span + "%" } }),
        days.map((d) => { const x = by[d], v_ = x ? dif(x) : null;
          const cls = v_ == null ? "gap" : Math.abs(v_) <= tol ? "in" : v_ > 0 ? "over" : "under";
          const hh = v_ == null ? 0 : Math.max(2, (100 * Math.abs(v_)) / span);
          return h("span", { class: "bal-b " + cls, onclick: v_ == null ? null : () => openDay(d, (st) => energySheet(st)), "data-tip": `${dateLabel(d, { weekday: "long", day: "numeric", month: "short" })}\n` + (v_ == null ? "Sin cerrar" : `${fmt(x[k])}${u} de ${fmt(x[tk])}${u} · ${signed(Math.round(v_))}${u}`) },
            v_ == null ? null : h("i", { style: v_ >= 0 ? { bottom: (100 * dn) / span + "%", height: hh + "%" } : { top: (100 * up) / span + "%", height: hh + "%" } })); })),
      h("div", { class: "pbars-x faint" }, h("span", null, dateLabel(days[0], { day: "numeric", month: "short" })), h("span", null, "hoy")),
      h("div", { class: "bal-leg faint" }, h("span", null, h("i", { class: "over" }), "Por encima"), h("span", null, h("i", { class: "in" }), `En objetivo (±${tol}${u.trim() === "g" ? " g" : ""})`), h("span", null, h("i", { class: "under" }), "Por debajo")));
  };
  draw();
  return card;
}
function stepsPanel(hist, goal) {
  const ds = (hist || []).filter((x) => x.steps != null);
  if (!ds.length) return null;
  goal = goal || 8000;
  const by = Object.fromEntries(ds.map((x) => [x.date, x.steps]));
  const byWk = Object.fromEntries(ds.map((x) => [x.date, x.steps_in_acts || 0]));
  const R_ = SR || evoR(), e0 = R_.gran === "todo" ? todayISO() : R_.end, a0 = daysBetween(R_.from, e0) > 365 ? addDays(e0, -365) : R_.from;
  const n = daysBetween(a0, e0) + 1, end = e0, days = Array.from({ length: n }, (_, i) => addDays(a0, i));
  const mx = Math.max(goal, ...ds.map((x) => x.steps)) * 1.08, avg = ds.reduce((a, x) => a + x.steps, 0) / ds.length;
  const best = ds.reduce((a, x) => (x.steps > a.steps ? x : a)), hit = ds.filter((x) => x.steps >= goal).length;
  const kpi = (l, v, s_) => h("div", { class: "kpi" }, h("div", { class: "l" }, l), h("div", { class: "v num" }, v), h("div", { class: "s" }, s_ || ""));
  return h("div", { class: "card panel" }, pgHead("Pasos", `objetivo ${fmt(goal)}`, () => stepsMore(hist, goal)),
    h("div", { class: "kpis k3" }, kpi("Media", fmt(avg), `${ds.length} ${ds.length === 1 ? "día" : "días"}`), kpi("Objetivo", `${hit} de ${ds.length}`, Math.round((100 * hit) / ds.length) + " % de los días"),
      kpi("Mejor día", fmt(best.steps), dateLabel(best.date, { day: "numeric", month: "short" }))),
    h("div", { class: "pbars" }, h("i", { class: "goal", style: { bottom: (100 * goal) / mx + "%" } }),
      days.map((d) => { const v = by[d], wv = byWk[d] || 0; return h("span", { class: v == null ? "gap" : v >= goal ? "ok" : "", onclick: v == null ? null : () => openStepsDay(d), style: { height: v == null ? "0" : Math.max(2, (100 * v) / mx) + "%" }, "data-tip": `${dateLabel(d, { weekday: "long", day: "numeric", month: "short" })}\n${v == null ? "Sin datos" : fmt(v) + " pasos" + (v >= goal ? " · objetivo cumplido" : "")}` + (v && wv ? `\n${fmt(wv)} del entreno` : "") },
        v && wv ? h("u", { style: { height: Math.min(100, (100 * wv) / v) + "%" } }) : null); })),
    h("div", { class: "pbars-x faint" }, h("span", null, dateLabel(days[0], { day: "numeric", month: "short" })), h("span", null, "hoy")));
}
// Pasos: arriba el acceso a cada día; las cifras del periodo, la media por día de la semana, las rachas y la gráfica
async function stepsMore(hist, goal) {
  const ds = (hist || []).filter((x) => x.steps != null);
  if (!ds.length) return openStepsDay(todayISO());
  const kpi = (l, v_, s_) => h("div", { class: "kpi" }, h("div", { class: "l" }, l), h("div", { class: "v num" }, v_), h("div", { class: "s" }, s_ || ""));
  const tot = ds.reduce((a, x) => a + x.steps, 0), avg = tot / ds.length, hit = ds.filter((x) => x.steps >= goal).length;
  const wk = ds.reduce((a, x) => a + (x.steps_in_acts || 0), 0);
  const sorted = [...ds].sort((a, b) => a.date.localeCompare(b.date)), lastD = sorted[sorted.length - 1];
  // Media por día de la semana (lunes primero)
  const wd = Array.from({ length: 7 }, () => []);
  for (const x of ds) { const [y, m, d] = x.date.split("-").map(Number); wd[(new Date(y, m - 1, d).getDay() + 6) % 7].push(x.steps); }
  const wavg = wd.map((L) => (L.length ? L.reduce((a, b) => a + b, 0) / L.length : null)), wmx = Math.max(goal, ...wavg.filter((x) => x != null)) * 1.05;
  const bestWd = wavg.indexOf(Math.max(...wavg.filter((x) => x != null)));
  const WD = ["Lun", "Mar", "Mié", "Jue", "Vie", "Sáb", "Dom"];
  // La semana/mes/… y las rachas: de lo ya cargado para este periodo (al momento); si aún no está, un hueco del mismo tamaño cargando
  // Rachas y récords son de siempre (con los datos hasta hoy); de este periodo, solo su gráfica y la comparación
  const R_ = SR || evoR(), RN = evoR(R_.gran, 0), pc = PROG.data[R_.k], pn = PROG.data[RN.k];
  const fill = (st, raw, now) => { if (!st || !raw || !now) return null; return stepsRecords(st, stepsPrep({ ...now, comparativa: raw.comparativa }, st), R_); };
  const ready = pc && pn && fill(pc.st, pc.pasos, pn.pasos);
  const recBox = h("div", null, ...(ready || [h("div", { class: "sgrid" }, h("div", { class: "card panel flat sk-box" }), h("div", { class: "card panel flat sk-box" }))]));
  pgSheet("Pasos", [
    pgDays("los pasos y el gasto de cada día", () => openStepsDay(lastD ? lastD.date : todayISO())),
    h("div", { class: "kpis k3" },
      kpi("Media", fmt(avg), "pasos al día"), kpi("Objetivo cumplido", `${hit} de ${ds.length}`, Math.round((100 * hit) / ds.length) + " % de los días"),
      kpi("Total", fmt(tot), wk ? `${fmt(wk)} del entreno` : `${ds.length} días`)),
    recBox,
    h("div", { class: "card panel flat" }, h("h3", null, "Por día de la semana"),
      h("div", { class: "wdb" }, wavg.map((x, i) => h("div", { class: "wdb-c" + (i === bestWd ? " best" : "") },
        h("b", { class: "num" }, x == null ? "—" : fmt(x / 1000, 1) + "k"),
        h("div", { class: "wdb-t" }, h("i", { class: x != null && x >= goal ? "ok" : "", style: { height: x == null ? "0" : Math.max(3, (100 * x) / wmx) + "%" } })),
        h("span", null, WD[i]))))),
  ], (v) => stepsMore(v.progress.history, v.progress.steps_goal));
  if (ready) return;
  try {
    const [v, vn] = await Promise.all([progLoad(R_), progLoad(RN)]), r = fill(v.st, v.pasos, vn.pasos);
    if (r) recBox.replaceChildren(...r); else recBox.remove();
  } catch (e) { recBox.remove(); }
}
// Calibración del gasto (Progreso): lo que dicen tus pesajes frente a lo que calcula el modelo
const CAL_ROWS = [["cal_ajuste_kcal", "Base: metabolismo y día a día", (v) => signed(v) + " kcal/día"], ["cal_pasos_factor", "Pasos", (v) => "× " + fmt(v, 2)], ["cal_ejercicio_factor", "Entrenos", (v) => "× " + fmt(v, 2)]];
// Qué parte de lo comido es aproximada (comidas fuera, sin etiqueta): explica parte del error del ajuste
function apxNote(hist) {
  const ds = (hist || []).filter((d) => d.entries > 0 && d.kcal), k = ds.reduce((a, d) => a + d.kcal, 0), ap = ds.reduce((a, d) => a + (d.approx_kcal || 0), 0);
  if (!k) return null;
  const p = Math.round((100 * ap) / k);
  return h("div", { class: "bd-apx cal-apx" }, h("div", { class: "bd-apx-bar" }, h("i", { style: { width: p + "%" } })),
    h("span", null, h("b", { class: "num" }, p + " %"), ` de lo que has comido ${ds.length === 1 ? "en el único día apuntado" : `en estos ${ds.length} días`} es aproximado (comidas fuera, productos sin etiqueta). ${p >= 25 ? "Es bastante: parte de la diferencia entre peso y balance puede venir de ahí." : "Es poco: tus datos son fiables para calibrar."}`));
}
function calPanel(cal) {
  if (!cal) return null;
  const ap = cal.applied || {}, est = cal.estimate, sd = cal.sd || {}, lr = cal.learned || {};
  const rows = CAL_ROWS.map(([k, l, f]) => h("div", { class: "cal-r" },
    h("div", { class: "grow" }, h("b", null, l), est ? h("div", { class: "faint sm" }, `tus datos dicen ${f(est[k])} ± ${k === "cal_ajuste_kcal" ? fmt(sd[k]) : fmt(sd[k], 2)}`) : null,
      est ? tip(h("div", { class: "cal-fi" },
        h("span", { class: "faint" }, "Fiabilidad ", h("span", { class: "fi-i" }, "ⓘ")), h("div", { class: "cal-bar" }, h("i", { style: { width: Math.round(Math.max(0, lr[k] || 0) * 100) + "%" } })),
        h("b", { class: "num" }, Math.round(Math.max(0, lr[k] || 0) * 100) + " %")), `Fiabilidad de este valor\nCuánto se fían tus datos de lo que dicen. Al principio el margen de error es amplio (base ±250 kcal, pasos y entrenos ±35 %) y se usa la fórmula tal cual: 0 %. Con cada semana de comidas y pesajes el margen se estrecha; si la base está en ±60, es un 76 % más estrecho: 76 %.\nCuanto más alta, más pesa este valor en tu gasto.`) : null),
    h("div", { class: "cal-v num" }, f(ap[k] ?? (k === "cal_ajuste_kcal" ? 0 : 1)))));
  const reload = async (p) => { await act(() => p); await refresh(); };
  return h("div", { class: "card panel" },
    h("div", { class: "row" }, h("h3", { style: { margin: 0 } }, "Calibración del gasto"), h("span", { class: "grow" }),
      h("span", { class: "pc-badge " + (cal.auto ? "ok" : "man") }, cal.auto ? "Automática" : "Manual")),
    h("p", { class: "faint sm cal-p" }, "Si apuntas todo lo que comes y te pesas por la mañana, el peso tiene que seguir al balance. Con la diferencia se corrige el gasto: los días sin entreno separan los pasos de la base y los de pocos pasos, la base de los pasos. Solo cambia lo que tus datos justifican; se revisa cada semana."),
    cal.ready ? null : h("div", { class: "note cal-n" }, cal.reason || "Aún sin datos suficientes."),
    apxNote(S.progress && S.progress.history),
    h("div", { class: "cal-list" }, rows),
    cal.updated ? h("div", { class: "faint sm", style: { marginTop: "6px" } }, "Última actualización: " + dateLabel(cal.updated, { day: "numeric", month: "short" })) : null,
    h("div", { class: "row", style: { gap: "8px", marginTop: "12px", flexWrap: "wrap" } },
      h("button", { class: "btn sm", onclick: () => calEditSheet(cal) }, icon("edit"), "Editar"),
      est && !cal.auto ? h("button", { class: "btn sm", onclick: () => reload(api("POST", "/api/calibration/apply", {})) }, "Usar lo que dicen mis datos") : null,
      !cal.auto ? h("button", { class: "btn sm ghost", onclick: () => reload(api("PUT", "/api/calibration", { cal_auto: "1" })) }, "Volver a automática") : null,
      h("span", { class: "grow" }),
      h("button", { class: "btn sm ghost danger", onclick: () => { if (confirm("¿Volver a los valores de fábrica? La calibración empieza de cero.")) reload(api("POST", "/api/calibration/reset", {})); } }, "Restablecer")));
}
function calEditSheet(cal) {
  const P = cal.params, D = cal.defaults;
  const F = [["cal_ajuste_kcal", "Base: metabolismo y día a día (kcal/día)", "+ = gastas más de lo calculado"], ["cal_pasos_factor", "Pasos (factor)", "1 = tal cual; 1,10 = un 10 % más"], ["cal_ejercicio_factor", "Entrenos (factor)", "1 = tal cual"]];
  const ins = {};
  const sh = sheet("Parámetros del gasto", [
    h("p", { class: "muted wz-p" }, "Al cambiarlos a mano, la calibración pasa a manual."),
    h("div", { class: "form" }, F.map(([k, l, d]) => h("label", { class: "fld" }, h("span", null, l, h("span", { class: "faint" }, ` · ${d} · de fábrica ${String(D[k]).replace(".", ",")}`)),
      ins[k] = h("input", { class: "input num", inputMode: "decimal", value: String(P[k]).replace(".", ",") }))))],
    [h("button", { class: "btn", onclick: () => sh.close() }, "Cancelar"), h("span", { class: "grow" }),
      h("button", { class: "btn primary", onclick: async () => {
        const body = {}; for (const [k] of F) { const n = parseNum(ins[k].value); if (n == null || Number.isNaN(n)) { toast("Valor no válido: " + k, { error: true }); return; } if (String(n) !== String(Number(P[k]))) body[k] = String(n); }
        if (Object.keys(body).length) await act(() => api("PUT", "/api/calibration", body), "Guardado");
        sh.close(); await refresh(); } }, "Guardar")], { guard: true });
}

function weeksTable(weeks) {
  if (!weeks.length) return h("div", { class: "muted" }, "Sin datos todavía.");
  return h("div", { class: "tbl-wrap" }, h("table", { class: "t" },
    h("tr", null, ...["Semana", "Días", "kcal", "Aprox.", "P", "C", "G", "Peso medio", "Δ", "Gasto est.", "Balance"].map((x, i) => h("th", { class: i > 0 ? "r" : "" }, x))),
    [...weeks].reverse().map((w) => h("tr", null, h("td", null, dateLabel(w.week, { day: "numeric", month: "short" })), h("td", { class: "r" }, `${w.days_logged}/${w.days}`),
      h("td", { class: "r num" }, !w.kcal ? "—" : fmt(w.kcal)), h("td", { class: "r num faint" }, w.approx_pct == null ? "—" : w.approx_pct + " %"), h("td", { class: "r num" }, !w.kcal ? "—" : fmt(w.protein_g)),
      h("td", { class: "r num" }, !w.kcal ? "—" : fmt(w.carbs_g)), h("td", { class: "r num" }, !w.kcal ? "—" : fmt(w.fat_g)),
      h("td", { class: "r num" }, w.weight == null ? "—" : kgf(w.weight)), h("td", { class: "r num" }, signedKg(w.weight_delta)),
      h("td", { class: "r num" }, w.tdee == null ? "—" : fmt(w.tdee)), h("td", { class: "r num" }, signed(w.balance))))));
}

function daysTable(hist) {
  if (!hist.length) return h("div", { class: "muted" }, "Sin días registrados.");
  return h("div", { class: "tbl-wrap" }, h("table", { class: "t" },
    h("tr", null, ...["Día", "", "kcal", "P", "C", "G", "Peso", "Media 7d", "Pasos", "Gasto", "Balance"].map((x, i) => h("th", { class: i > 1 ? "r" : "" }, x))),
    [...hist].reverse().map((d) => {
      const m = d.missing || [], mk = (f) => (m.includes(f) ? "*" : "");
      return h("tr", { class: "click", onclick: () => goDay(d.date) }, h("td", null, dateLabel(d.date, { weekday: "short", day: "numeric", month: "short" })),
        h("td", null, d.status === "cerrado" ? h("span", { class: "pill closed", title: "Cerrado" }, icon("lock")) : ""),
        h("td", { class: "r num" }, d.entries ? fmt(d.kcal) + mk("kcal") : "—"), h("td", { class: "r num" }, d.entries ? fmt(d.protein_g) + mk("protein_g") : "—"),
        h("td", { class: "r num" }, d.entries ? fmt(d.carbs_g) + mk("carbs_g") : "—"), h("td", { class: "r num" }, d.entries ? fmt(d.fat_g) + mk("fat_g") : "—"),
        h("td", { class: "r num" }, d.weight_kg == null ? "—" : kgf(d.weight_kg)), h("td", { class: "r num" }, d.avg7 == null ? "—" : kgf(d.avg7)),
        h("td", { class: "r num" }, d.steps == null ? "—" : fmt(d.steps)), h("td", { class: "r num" }, fmt(d.tdee) + (d.tdee_complete ? "" : "*")),
        h("td", { class: "r num" }, d.entries ? signed(d.balance) : "—"));
    })));
}

// ----------------------------------------------------------------- ajustes
function hevyBox() {
  const box = h("div");
  const draw = async () => {
    const hv = await api("GET", "/api/hevy").catch(() => ({ configured: false }));
    const key = h("input", { class: "input", type: "password", placeholder: hv.configured ? "Guardada " + hv.key_hint + " · pega otra para cambiarla" : "Pega tu API key de Hevy", autocomplete: "off" });
    const lr = hv.last_result;
    box.replaceChildren(
      h("div", { class: "row" }, h("div", { class: "grow" }, key),
        h("button", { class: "btn", onclick: async () => { if (!key.value.trim()) return; await act(() => api("PUT", "/api/hevy", { api_key: key.value.trim() }), "API key guardada"); draw(); } }, "Guardar"),
        hv.configured ? h("button", { class: "btn primary", onclick: async () => { await hevySync(); draw(); } }, "Sincronizar") : null),
      h("div", { class: "note" }, hv.configured
        ? [`Conectado. Sincroniza solo al arrancar y cada 20 min.`, hv.last_sync ? ` Última: ${hv.last_sync}` : "", lr ? ` (${lr.created} nuevos, ${lr.updated} actualizados)` : "", " · ",
          h("a", { href: "#", onclick: async (e) => { e.preventDefault(); await hevySync(true); draw(); } }, "reimportar todo"), " · ",
          h("a", { href: "#", onclick: async (e) => { e.preventDefault(); await act(() => api("PUT", "/api/hevy", { api_key: "" }), "Hevy desconectado"); draw(); } }, "desconectar")]
        : "Necesita Hevy PRO. Crea la clave en hevy.com/settings?developer (Ajustes → Desarrollador) y pégala aquí. Se guarda solo en este ordenador."));
  };
  draw();
  return box;
}

// ---- Conectar un agente (Claude, ChatGPT, Codex…): conector MCP en <web>/mcp con inicio de sesión (OAuth).
// El agente se conecta él solo: la persona añade la dirección, inicia sesión aquí y pulsa «Permitir».
// Cada agente con su logotipo (web/logos, ver LEEME allí) y su color de marca.
const MCP_URL = () => location.origin + "/mcp";
const AGENTS = [
  { k: "claude", n: "Claude", sub: "Web, escritorio, móvil y Cowork", logo: "claude.png", c: "#d97757",
    steps: () => [["Añádelo en Claude", "«+ Añadir» → «Añadir conector personalizado» → nombre «Salud», pega la dirección y «Continuar». Lo demás, como viene (Iniciar sesión ahora · Usar la identidad publicada de Claude · sin encabezados) → Añadir.", { href: "https://claude.ai/customize/connectors", t: "Abrir conectores de Claude" }],
      ["Pulsa «Conectar» y luego «Permitir»", ""],
      ["Quita los avisos", "En ese mismo conector, cambia «Requiere aprobación» por «Permitir siempre» (en los dos grupos de herramientas). Si no, te pedirá permiso cada vez que apunte algo."]] },
  { k: "claude-code", n: "Claude Code", sub: "Terminal", logo: "claude-code.png", c: "#d97757",
    steps: (u) => [["Ejecuta en una terminal", "", `claude mcp add --transport http --scope user salud ${u}`],
      ["En Claude Code: /mcp → salud → Authenticate", "y pulsa «Permitir»."]] },
  { k: "chatgpt", n: "ChatGPT", sub: "Plus o superior · desde la web", logo: "chatgpt.png", c: "#10a37f",
    steps: () => [["Añádelo en ChatGPT", "En chatgpt.com: Complementos → «+» → «Añadir servidor MCP personalizado» → nombre «Salud», pega la dirección y deja la autenticación en OAuth → «Entiendo y quiero continuar» → «Crear como complemento».", { href: "https://chatgpt.com/plugins", t: "Abrir complementos de ChatGPT" }],
      ["Instálalo y pulsa «Permitir»", "Si no se instala solo, ábrelo en tus complementos y pulsa «+»."]] },
  { k: "codex", n: "Codex", sub: "OpenAI · app o CLI", logo: "codex.svg", c: "#7b6cf6",
    steps: (u) => [["Ejecuta en una terminal", "", `codex mcp add salud --url ${u}`, "codex mcp login salud"], ["Pulsa «Permitir»", ""]] },
  { k: "antigravity", n: "Antigravity", sub: "Google · IDE o CLI", logo: "antigravity.svg", c: "#4285f4",
    steps: (u) => [["Añádelo a su configuración MCP", "", `{"mcpServers": {"salud": {"serverUrl": "${u}"}}}`], ["Pulsa «Permitir» cuando se abra esta web", ""]] },
  { k: "otro", n: "Otro agente", sub: "Que admita MCP", logo: null, c: "#8a8f98",
    steps: () => [["Añade un servidor MCP remoto", "Con la dirección de arriba (HTTP + OAuth)."], ["Pulsa «Permitir» cuando se abra esta web", ""]] },
];
// Agente declarado por el propio agente al conectarse (puede no coincidir con el elegido en la web).
const agentOf = (name) => AGENTS.find((a) => name && (a.k === name || name.startsWith(a.k) || a.n.toLowerCase() === name)) || { k: name || "otro", n: name ? name[0].toUpperCase() + name.slice(1) : "Agente", logo: null, c: "#8a8f98" };
// Plan B para agentes sin MCP: token personal (cabecera Authorization: Bearer en /mcp, o el cliente salud_remoto.py del repositorio).
function agentPrompt(ag, tok) {
  const me = ag.k === "otro" ? "<tu nombre: claude, chatgpt, codex…>" : ag.k;
  return `Usa mi sistema de salud (comida, peso y entrenos): ${location.origin}\n` +
    `Si admites servidores MCP: conecta ${MCP_URL()} con la cabecera «Authorization: Bearer ${tok}».\n` +
    `Si no: clona https://github.com/eulogioqt/salud, guarda el token con «python3 app/salud_remoto.py login ${tok} --agente ${me}» (no lo repitas) y sigue AGENTS.md. ` +
    `Tu entorno necesita salir a internet a ${location.host} y github.com; si no puede, dime qué activar.\n` +
    `Después lee mi contexto (si está vacío, pregúntame mis objetivos).`;
}
const agentConnected = () => !!(S.me && S.me.agente && S.me.agente.connected);
function agentLogo(ag, size = 36) {
  return h("span", { class: "ag-logo", style: { width: size + "px", height: size + "px" } },
    ag.logo ? h("img", { src: "/logos/" + ag.logo, alt: "", width: size, height: size, class: ag.logo.endsWith(".png") ? "full" : "" }) : h("span", { class: "ag-dots" }, "…"));
}
const agentsUsed = () => (S.me && S.me.agente && S.me.agente.agents) || [];
function agentBtn(ag, onclick, connected) {
  return h("button", { class: "agent-btn" + (connected ? " on" : ""), style: { "--ac": ag.c }, onclick, disabled: !!connected }, agentLogo(ag),
    h("span", { class: "ag-t" }, h("b", null, ag.n), h("span", null, ag.sub)), connected ? h("span", { class: "ok-dot" }, "✓") : h("span", { class: "ag-go" }, icon("right")));
}
async function refreshAgents() {
  const r = await api("GET", "/api/token").catch(() => null);
  if (r && S.me) { S.me.agente = r; drawAccount(); if (S.onAgents) S.onAgents(); }
  return r;
}
// Lista de agentes conectados con su logo, último uso y «Desconectar» (borra su token: deja de funcionar al momento).
function agentList(onChange) {
  const a = (S.me && S.me.agente) || {};
  const used = a.agents || [];
  if (!used.length) return h("div", { class: "warn-t" }, "⚠ Ningún agente conectado");
  return h("div", { class: "ag-list" }, used.map((t) => { const ag = agentOf(t.agent || t.kind);
    return h("div", { class: "ag-item" }, agentLogo(ag, 32), h("div", { class: "grow" }, h("b", null, ag.n), h("div", { class: "faint" }, (t.via === "mcp" ? "Conector · " : "Token · ") + `último uso ${t.used}` + (t.kind && t.agent && !(t.agent || "").startsWith(t.kind) ? ` · elegido «${agentOf(t.kind).n}» en la web` : ""))),
      h("button", { class: "btn sm", onclick: async () => { if (!confirm(`¿Desconectar ${ag.n}? Su token dejará de funcionar.`)) return; await api("DELETE", "/api/token/" + t.id); await refreshAgents(); toast(ag.n + " desconectado"); onChange && onChange(); } }, "Desconectar")); }));
}
function copyLine(text, cls = "") {
  const done = h("span", { class: "faint" });
  return h("div", { class: "copy-line " + cls }, h("code", null, text),
    h("button", { class: "btn sm", onclick: async () => { try { await navigator.clipboard.writeText(text); done.textContent = "✓"; setTimeout(() => (done.textContent = ""), 1500); } catch (e) { toast("Cópialo a mano", { error: true }); } } }, "Copiar"), done);
}
function connectAgent() {
  let timer = null;
  const sh = sheet("Conectar un agente", null, null, { onClose: () => clearInterval(timer) });
  const step1 = () => sh.set("Conectar un agente", [
    h("p", { class: "muted", style: { marginTop: 0 } }, "Tu agente podrá apuntar y consultar tus comidas, peso y entrenos, solo en tu cuenta. Se conecta con esta web como una app más: inicias sesión y le das permiso. Puedes desconectarlo cuando quieras."),
    h("div", { class: "agent-grid" }, AGENTS.map((ag) => { const on = ag.k !== "otro" && agentsUsed().some((t) => t.kind === ag.k || t.agent === ag.k);
      return on ? agentBtn({ ...ag, sub: "Conectado" }, null, true) : agentBtn(ag, () => step2(ag)); })),
    agentConnected() ? h("div", null, h("div", { class: "sec-t" }, "Conectados"), agentList(step1)) : null]);
  const watch = async (status, ag, doneN) => {
    await refreshAgents();
    const before = new Set(((S.me && S.me.agente && S.me.agente.agents) || []).map((t) => t.id));
    clearInterval(timer);
    timer = setInterval(async () => {
      const r = await refreshAgents();
      const t = r && (r.agents || []).find((x) => !before.has(x.id));
      if (t) {
        clearInterval(timer); const real = agentOf(t.agent || t.kind);
        status.replaceChildren(agentLogo(real, 22), h("span", null, `Conectado: ${real.n}` + (t.agent && ag.k !== "otro" && !t.agent.startsWith(ag.k) ? ` (elegiste ${ag.n})` : "") + ". Ya puedes pedirle cosas."));
        status.classList.add("done"); if (doneN) { doneN.textContent = "✓"; doneN.classList.add("ok"); }
        const nm = sh.el.querySelector(".no-mcp"); if (nm) nm.closest(".sheet-f").classList.add("hidden");
      }
    }, 3000);
  };
  const step2 = (ag) => {
    const status = h("div", { class: "agent-wait soft" }, "Cuando pulses «Permitir», aquí pondrá «Conectado».");
    const doneN = h("span", { class: "n" }, String(ag.steps(MCP_URL()).length + 1));
    const u = MCP_URL();
    const steps = ag.steps(u);
    const extra = (x) => (typeof x === "object" ? h("a", { class: "btn sm ext", href: x.href, target: "_blank", rel: "noopener" }, x.t, " ↗")
      : /^(claude|codex|\{)/.test(x) ? copyLine(x) : h("div", { class: "muted" }, x));
    const noMcp = async () => {
      let tok; try { tok = (await api("POST", "/api/token", { kind: ag.k })).token; } catch (e) { toast(e.message, { error: true }); return; }
      sh.set("Conectar con un token", [h("p", { class: "muted", style: { marginTop: 0 } }, "Para agentes sin conectores. Pégale este mensaje a tu agente; el token solo se muestra ahora."),
        h("textarea", { class: "input mono-ta", rows: 8, readonly: true, onclick: (e) => e.target.select() }, agentPrompt(ag, tok))],
        [h("span", { class: "grow" }), h("button", { class: "btn primary", onclick: async (e) => { try { await navigator.clipboard.writeText(agentPrompt(ag, tok)); e.target.textContent = "✓ Copiado"; } catch (x) { toast("Cópialo a mano", { error: true }); } } }, "Copiar mensaje")],
        { back: () => step2(ag) });
    };
    sh.set("Conectar " + ag.n, [
      copyLine(u, "big"),
      h("div", { class: "agent-steps simple" },
        steps.map(([t, d, ...rest], i) => h("div", { class: "ast" }, h("span", { class: "n" }, String(i + 1)),
          h("div", null, h("b", null, t), d ? h("div", { class: "muted" }, d) : null, rest.map(extra)))),
        h("div", { class: "ast" }, doneN, h("div", null, h("b", null, "Escríbele en cualquier chat"), h("div", { class: "muted" }, (ag.k === "chatgpt" ? "Con @Salud en el mensaje (y @Hevy para tus entrenos): " : "") + "«Apunta mi desayuno», «¿cuánto llevo hoy?», «cierra el día»…"), status)))],
      [h("span", { class: "grow" }), h("button", { class: "btn ghost sm no-mcp", onclick: noMcp }, "Mi agente no tiene conectores")],
      { back: step1, titleExtra: agentLogo(ag, 26) });
    watch(status, ag, doneN);
  };
  step1();
}
function agentRow() {
  const box = h("div");
  const draw = () => box.replaceChildren(agentList(draw), h("div", { class: "row", style: { marginTop: "8px", justifyContent: "flex-end" } }, h("button", { class: "btn primary", onclick: connectAgent }, agentConnected() ? "Conectar otro" : "Conectar un agente")));
  draw();
  return box;
}

// ---- Objetivo diario: fijo o según el gasto del día (kcal = gasto estimado ± diferencia; proteína por kg, grasa en %)
const goalName = (off) => (off == null ? "" : off < -50 ? `déficit de ${fmt(-off)} kcal` : off > 50 ? `superávit de ${fmt(off)} kcal` : "mantenimiento");
const tgLine = (t) => (t && t.kcal ? `${fmt(t.kcal)} kcal · P ${fmt(t.protein_g)} · C ${fmt(t.carbs_g)} · G ${fmt(t.fat_mid_g)} g` : "—");
function targetCard(tg, onSaved) {
  const dyn = tg && tg.mode === "gasto";
  return h("button", { class: "tg-card", onclick: () => targetSheet(tg, onSaved) },
    h("span", { class: "sic e" }, dyn ? "🔥" : "🎯"),
    h("div", { class: "grow" }, h("b", null, !tg || !tg.mode ? "Sin objetivo" : dyn ? "Según tu gasto · " + goalName(tg.kcal_offset) : "Fijo"),
      h("div", { class: "faint" }, (dyn ? "Hoy: " : "") + tgLine(tg) + (dyn ? ` · P ${fmt(tg.protein_per_kg, 1)} g/kg · G ${fmt((tg.fat_min_pct + tg.fat_max_pct) / 2)} %` : ""))),
    h("span", { class: "lnk" }, "Cambiar ›"));
}
function targetSheet(tg, onSaved) {
  tg = tg || {};
  let mode = tg.mode === "gasto" ? "gasto" : "fijo";
  const off = numIn(tg.kcal_offset ?? -300, "0"), ppk = numIn(tg.protein_per_kg ?? 2, "2"), fpct = numIn(tg.fat_min_pct != null ? (tg.fat_min_pct + tg.fat_max_pct) / 2 : 30, "30");
  const kc = numIn(tg.mode === "gasto" ? null : tg.kcal), p = numIn(tg.mode === "gasto" ? null : tg.protein_g), fg = numIn(tg.mode === "gasto" ? null : tg.fat_mid_g);
  const vf = h("input", { class: "input", type: "date", value: todayISO() });
  const prev = h("div", { class: "tg-prev" }), body = h("div");
  const presets = [[-500, "Perder", "≈ −0,45 kg/sem"], [-300, "Perder suave", "≈ −0,3 kg/sem"], [0, "Mantener", "comer lo que gastas"], [250, "Ganar", "≈ +0,2 kg/sem"]];
  const pills = h("div", { class: "tg-pre" });
  const drawPills = () => pills.replaceChildren(...presets.map(([v_, l, d]) => h("button", { class: "tg-p" + (parseNum(off.value) === v_ ? " on" : ""), onclick: () => { off.value = String(v_); drawPills(); upd(); } },
    h("b", null, l), h("span", null, v_ === 0 ? "±0 kcal" : signed(v_) + " kcal"), h("em", null, d))));
  const payload = () => mode === "gasto"
    ? { mode, kcal_offset: parseNum(off.value), protein_per_kg: parseNum(ppk.value), fat_min_pct: parseNum(fpct.value), fat_max_pct: parseNum(fpct.value) }
    : { mode, kcal: parseNum(kc.value), protein_g: parseNum(p.value), fat_min_g: parseNum(fg.value), fat_max_g: parseNum(fg.value) };
  let timer = null;
  const upd = () => { clearTimeout(timer); timer = setTimeout(async () => {
    try {
      const r = await api("POST", "/api/targets/preview", payload());
      if (r.dynamic_error) { prev.className = "tg-prev err"; prev.replaceChildren(r.dynamic_error); return; }
      prev.className = "tg-prev";
      prev.replaceChildren(...[h("span", { class: "faint" }, mode === "gasto" ? "Hoy te saldría" : "Tu objetivo"),
        h("div", { class: "tg-big num" }, fmt(r.kcal), h("small", null, " kcal")),
        h("div", { class: "mchips num" }, h("i", { class: "p" }, fmt(r.protein_g) + " g"), h("i", { class: "c" }, fmt(r.carbs_g) + " g"), h("i", { class: "g" }, fmt(r.fat_mid_g) + " g")),
        mode === "gasto" ? h("div", { class: "faint tg-why" }, `Gasto estimado ${fmt(r.base_kcal)} kcal sin contar la digestión → comer ${fmt(r.kcal)} kcal para quedar en ${signed(r.kcal_offset || 0)} kcal de balance.`,
          r.steps_pending ? ` Pasos: ${r.steps_plan ? stepsPlanTxt({ target: r, date: todayISO(), today: todayISO() }) : fmt(r.projected_steps || 0) + " previstos"}.` : "", ` Proteína con ${kgf(r.weight_kg)} kg.`) : null].filter(Boolean));
    } catch (e) { prev.className = "tg-prev err"; prev.replaceChildren(e.message); }
  }, 250); };
  [off, ppk, fpct, kc, p, fg].forEach((x) => x.addEventListener("input", () => { drawPills(); upd(); }));
  const seg = h("div", { class: "seg tg-seg" });
  const draw = () => {
    seg.replaceChildren(...[["gasto", "Según mi gasto"], ["fijo", "Fijo"]].map(([k, l]) => h("button", { class: mode === k ? "on" : "", onclick: () => { mode = k; draw(); } }, l)));
    body.replaceChildren(...(mode === "gasto" ? [
      h("p", { class: "muted tg-help" }, "Cada día el objetivo se ajusta a lo que gastas (metabolismo, pasos y entreno) más o menos la diferencia que elijas. Si entrenas o andas más, puedes comer más."),
      pills,
      h("div", { class: "grid3 tg-g" }, h("div", null, h("label", { class: "f" }, "Diferencia (kcal/día)"), off), h("div", null, h("label", { class: "f" }, "Proteína (g por kg)"), ppk),
        h("div", null, h("label", { class: "f" }, "Grasa (% de las kcal)"), fpct)),
      h("div", { class: "faint tg-help" }, "Proteína: 1,6–2,2 g/kg para mantener o ganar músculo. Grasa: 25–30 % es lo habitual. Los carbohidratos son el resto."),
    ] : [
      h("p", { class: "muted tg-help" }, "Las mismas cifras todos los días. Los carbohidratos son lo que queda."),
      h("div", { class: "grid3" }, h("div", null, h("label", { class: "f" }, "kcal"), kc), h("div", null, h("label", { class: "f" }, "Proteína g"), p), h("div", null, h("label", { class: "f" }, "Grasa g"), fg)),
    ]), prev);
    drawPills(); upd();
  };
  const sh = sheet("Objetivo diario", [seg, body], [h("span", { class: "grow" }),
    h("button", { class: "btn primary", onclick: async () => {
      try { await api("POST", "/api/targets", { ...payload(), valid_from: vf.value, provisional: true, note: "Editado desde la web" }); } catch (e) { toast(e.message, { error: true }); return; }
      toast("Objetivo guardado"); sh.close(); await refresh(); onSaved && onSaved(); } }, "Guardar")], { guard: true });
  draw();
}
// ---- Primeros pasos (obligatorio la primera vez): tus datos → conectar tu agente (y él hace el resto) o, sin agente, objetivo y Hevy a mano
async function welcomeSheet() {
  const data = await api("GET", "/api/settings"); const st = data.settings;
  let page = "datos", path = null;
  const sexo = { v: st.sexo || "" };
  const born = h("input", { class: "input", type: "date", value: st.fecha_nacimiento || "" });
  const alt = numIn(st.altura_cm || null, "cm"), kg = numIn(st.peso_estimado_kg || null, "kg");
  const hevyOut = h("div", { class: "wz-res" });
  const order = () => (path === "manual" ? ["datos", "agente", "objetivo", "hevy"] : ["datos", "agente", "listo"]);
  const finish = async () => { await api("PUT", "/api/notes/bienvenida", { body: "hecho " + todayISO() }).catch(() => {}); done = true; sh.close(); await refresh(); };
  let done = false;
  const go = (p) => { page = p; draw(); };
  const P = {
    datos: () => ["Tus datos", [
      h("p", { class: "muted wz-p" }, "Para calcular cuánto gastas al día. Solo lo ves tú."),
      h("div", { class: "seg wz-seg" }, [["H", "Hombre"], ["M", "Mujer"]].map(([k, l]) => h("button", { class: sexo.v === k ? "on" : "", onclick: (e) => { sexo.v = k; e.target.parentNode.querySelectorAll("button").forEach((b) => b.classList.toggle("on", b === e.target)); } }, l))),
      h("div", { class: "grid3 wz-g" }, h("div", null, h("label", { class: "f" }, "Fecha de nacimiento"), born), h("div", null, h("label", { class: "f" }, "Altura (cm)"), alt), h("div", null, h("label", { class: "f" }, "Peso aproximado (kg)"), kg))],
      [h("span", { class: "grow" }), h("button", { class: "btn primary", onclick: async () => {
        if (!sexo.v || !born.value || !(parseNum(alt.value) > 0) || !(parseNum(kg.value) > 0)) return toast("Rellena los cuatro datos", { error: true });
        try { await api("PUT", "/api/settings", { sexo: sexo.v, fecha_nacimiento: born.value, altura_cm: String(parseNum(alt.value)), peso_estimado_kg: String(parseNum(kg.value)) }); } catch (e) { return toast(e.message, { error: true }); }
        go("agente"); } }, "Siguiente")]],
    agente: () => ["Tu agente", [
      h("p", { class: "muted wz-p" }, "Con tu Claude (u otro agente) apuntas comidas hablando, le mandas capturas de Hevy o de la báscula, y él te configura el objetivo y vuelca tu historial."),
      agentConnected() ? h("div", { class: "agent-wait soft done", style: { marginBottom: "12px" } }, "✓ Agente conectado.") : null,
      h("button", { class: "wz-choice main", onclick: () => { path = "agente"; if (agentConnected()) go("listo"); else connectAgent(); } },
        h("b", null, agentConnected() ? "Seguir con mi agente" : "Conectar mi agente"), h("span", null, "Recomendado: lo demás lo haces hablando con él.")),
      h("button", { class: "wz-choice", onclick: () => { path = "manual"; go("objetivo"); } }, h("b", null, "Prefiero hacerlo a mano"), h("span", null, "Eliges tu objetivo y subes tu Hevy aquí. Puedes conectar un agente cuando quieras."))],
      [h("button", { class: "btn ghost", onclick: () => go("datos") }, "Atrás")]],
    listo: () => ["¡Listo!", [
      h("div", { class: "wz-big" }, "💬"),
      h("p", { class: "wz-p", style: { fontSize: "15px" } }, "Abre un chat nuevo con tu agente y dile:"),
      copyLine("Empezar con Salud", "big"),
      h("p", { class: "muted wz-p", style: { marginTop: "12px" } }, "Te preguntará qué quieres conseguir, te dejará fijado el objetivo y te ayudará a volcar tu historial de Hevy. Después ya puedes usarlo: «apunta mi desayuno», «cierra el día»…")],
      [h("button", { class: "btn ghost", onclick: () => go("agente") }, "Atrás"), h("span", { class: "grow" }), h("button", { class: "btn primary", onclick: finish }, "Terminar")]],
    objetivo: () => ["Tu objetivo", [
      h("p", { class: "muted wz-p" }, "Recomendado: según tu gasto. Cada día se ajusta a lo que gastas (metabolismo, pasos y entreno) más o menos lo que elijas."),
      targetCard(data.current_target, async () => { const d2 = await api("GET", "/api/settings"); data.current_target = d2.current_target; draw(); })],
      [h("button", { class: "btn ghost", onclick: () => go("agente") }, "Atrás"), h("span", { class: "grow" }), h("button", { class: "btn primary", onclick: () => go("hevy") }, "Siguiente")]],
    hevy: () => ["Tus entrenos de Hevy", [
      h("p", { class: "muted wz-p" }, "Opcional. Si usas Hevy, trae tu historial: récords, rangos y progreso salen de ahí."),
      h("ol", { class: "wz-ol" }, h("li", null, "En Hevy: ", h("b", null, "Perfil → ⚙ Ajustes → Exportar e importar datos → Exportar entrenos"), "."), h("li", null, "Sube aquí el archivo .csv:")),
      h("button", { class: "btn", onclick: () => { const fi = h("input", { type: "file", accept: ".csv,.json,text/csv,application/json" });
        fi.addEventListener("change", async () => { const f = fi.files[0]; if (!f) return; hevyOut.textContent = "Importando…";
          try { const r = await api("POST", "/api/hevy/import-csv", { csv: await f.text() }); hevyOut.textContent = `✓ ${r.created} entrenos importados` + (r.updated ? ` · ${r.updated} actualizados` : ""); } catch (e) { hevyOut.textContent = e.message; } });
        fi.click(); } }, "Subir archivo de Hevy"), hevyOut],
      [h("button", { class: "btn ghost", onclick: () => go("objetivo") }, "Atrás"), h("span", { class: "grow" }), h("button", { class: "btn primary", onclick: finish }, "Terminar")]],
  };
  const sh = sheet("Primeros pasos", null, null, { onClose: () => { S.onAgents = null; if (!done) setTimeout(() => api("GET", "/api/notes/bienvenida").then((n) => { if (!n.body) toast("Se mostrará hasta completar los primeros pasos"); }).catch(() => {}), 50); } });
  let wasOn = agentConnected();
  S.onAgents = () => { if (agentConnected() !== wasOn) { wasOn = agentConnected(); if (page === "agente" && wasOn && path === "agente") go("listo"); else if (page === "agente") draw(); } };
  const draw = () => {
    const [title, body, foot] = P[page]();
    const ord = order(), i = ord.indexOf(page);
    sh.set(title, [h("div", { class: "wz-dots" }, ord.map((_, k) => h("i", { class: k === i ? "on" : k < i ? "done" : "" }))), ...body], foot, { sub: `Paso ${i + 1} de ${ord.length}` });
  };
  draw();
}
// Ajustes, como los del móvil: grupos de filas (nombre a la izquierda, valor a la derecha) que se guardan al cambiarlos.
// La cuenta (sesión, conexiones con agentes) está en Perfil; aquí solo lo que afina la app.
async function settingsSheet() {
  const data = await api("GET", "/api/settings");
  const tg = data.current_target || {}, st = data.settings;
  let sh = null;
  const save = async (body, msg = "Guardado") => { try { const r = await api("PUT", "/api/settings", body); Object.assign(st, r); toast(msg); return true; } catch (e) { toast(e.message, { error: true }); return false; } };
  const row = (label, sub, ctl, onclick) => h(onclick ? "button" : "label", { class: "set-row" + (onclick ? " tap" : ""), onclick },
    h("span", { class: "grow" }, h("b", null, label), sub ? h("span", null, sub) : null), ctl, onclick ? h("span", { class: "chev" }, icon("right")) : null);
  const unitIn = (k, unit, ph) => { const inp = h("input", { class: "set-in num", inputMode: "decimal", value: st[k] ? String(st[k]).replace(".", ",") : "", placeholder: ph || "—" });
    inp.addEventListener("change", () => { const v = parseNum(inp.value); save({ [k]: v == null ? "" : String(v) }); });
    return h("span", { class: "set-val" }, inp, h("span", { class: "faint" }, unit)); };
  const age = () => { const b = st.fecha_nacimiento; if (!b) return null; const t = todayISO(); return +t.slice(0, 4) - +b.slice(0, 4) - (t.slice(5) < b.slice(5) ? 1 : 0); };
  const birth = h("input", { class: "set-in", type: "date", max: todayISO(), value: st.fecha_nacimiento || "" });
  const ageTx = h("span", null, age() != null ? `${age()} años` : "Para la edad");
  birth.addEventListener("change", async () => { if (await save({ fecha_nacimiento: birth.value })) ageTx.textContent = age() != null ? `${age()} años` : "Para la edad"; });
  const sexSeg = () => h("span", { class: "seg set-seg" }, [["H", "Hombre"], ["M", "Mujer"]].map(([k, l]) =>
    h("button", { type: "button", class: (st.sexo || "").toUpperCase() === k ? "on" : "", onclick: async (e) => { e.preventDefault(); if (await save({ sexo: k })) draw(); } }, l)));
  // Ciclo: un resumen y, al tocarlo, sus ajustes (activarlo, anticonceptivo, píldora y avisos)
  let cy = null;
  api("GET", "/api/ciclo").then((v) => { cy = v; draw(); }).catch(() => {});
  const cycle = () => {
    if (!cy || (!cy.activo && (st.sexo || "").toUpperCase() !== "M")) return null;
    const M = { ninguno: "Sin anticonceptivo", pildora: "Con píldora", otro: "Otro anticonceptivo" }, p = cy.pildora;
    const sub = !cy.activo ? "Desactivado" : [M[cy.metodo], cy.metodo === "pildora" && p ? `${p.pauta.replace("+0", " seguidas").replace("+", " + ")}${p.hora ? " · a las " + p.hora : ""}` : null].filter(Boolean).join(" · ");
    return [h("div", { class: "sec-t" }, "Ciclo"), h("div", { class: "set-list" }, row("Seguimiento del ciclo", sub, null, () => cycSettingsSheet(cy, async () => { cy = await api("GET", "/api/ciclo"); draw(); })))];
  };
  const histSheet = () => sheet("Historial de objetivos", h("div", { class: "thist" }, [...data.targets].reverse().map((t) => h("div", { class: "thist-r" },
    h("span", { class: "thist-d" }, dateLabel(t.valid_from, { day: "numeric", month: "short", year: "numeric" })),
    h("span", { class: "grow" }, t.mode === "gasto"
      ? `Según tu gasto · ${signed(t.kcal_offset || 0)} kcal · P ${fmt(t.protein_per_kg, 1)} g/kg · G ${fmt(((t.fat_min_pct || 0) + (t.fat_max_pct || 0)) / 2)} %`
      : `Fijo · ${fmt(t.kcal)} kcal · P ${fmt(t.protein_g)} g · G ${fmt(((t.fat_min_g || 0) + (t.fat_max_g || t.fat_min_g || 0)) / 2)} g`,
      t.provisional ? h("span", { class: "faint" }, " · provisional") : null)))));
  const draw = () => {
    const body = [
      h("div", { class: "sec-t" }, "Objetivo diario"),
      targetCard(tg, () => { sh.close(); settingsSheet(); }),
      data.targets.length > 1 ? h("button", { class: "set-more", onclick: histSheet }, "Historial de objetivos", icon("right")) : null,
      h("div", { class: "sec-t" }, "Tu perfil"),
      h("div", { class: "set-list" },
        row("Altura", null, unitIn("altura_cm", "cm", "170")),
        row("Fecha de nacimiento", ageTx, birth),
        h("div", { class: "set-row" }, h("span", { class: "grow" }, h("b", null, "Sexo")), sexSeg()),
        row("Peso sin pesajes", "Solo si aún no te has pesado nunca", unitIn("peso_estimado_kg", "kg"))),
      h("div", { class: "note" }, "Sirven para calcular lo que gastas (metabolismo basal) y tus niveles de fuerza."),
      h("div", { class: "sec-t" }, "Pulso"),
      h("div", { class: "set-list" }, row("FC máxima", age() != null ? `Para las zonas. Vacía: 220 − edad = ${220 - age()} (como Zepp)` : "Para las zonas. Vacía: 220 − edad", unitIn("fc_max", "lpm", age() != null ? String(220 - age()) : "—"))),
      (st.sexo || "").toUpperCase() === "M" ? cycle() : null,
      h("div", { class: "sec-t" }, "Datos"),
      h("div", { class: "set-list" },
        h("a", { class: "set-row tap", href: "/api/export.zip" }, h("span", { class: "grow" }, h("b", null, "Exportar todo"), h("span", null, "Un ZIP con todo en JSON y CSV")), h("span", { class: "chev" }, icon("out"))),
        row("Copia de seguridad ahora", S.me ? "Se hacen solas al arrancar y una vez al día, en el servidor" : "Se hacen solas al arrancar y una vez al día, en Salud\\backups", null,
          async () => { try { const r = await api("POST", "/api/backup", { reason: "manual" }); toast("Copia creada: " + r.path.split(/[\\/]/).pop()); } catch (e) { toast(e.message, { error: true }); } })),
    ].flat().filter(Boolean);
    if (sh && sh.el.isConnected) sh.set("Ajustes", body, null, {}); else sh = sheet("Ajustes", body, null, {});
  };
  draw();
}
// Menú de cuenta (arriba a la derecha): nombre, Ajustes y Cerrar sesión
// ---- Actividad: todo lo que se cambia en la cuenta y quién lo hizo (tú en la web, cada agente con su logo, el móvil).
// Una línea por cambio (lo hecho de golpe se junta: «y 3 más»); al tocarla, el detalle y los datos tal cual.
const cap = (x) => x ? x[0].toUpperCase() + x.slice(1) : x;
const whoName = (w) => w === "tu" ? "Tú" : w === "movil" ? "Móvil" : w.startsWith("agente:") ? agentOf(w.slice(7)).n : "Tu agente";
function whoAvatar(w, size = 30) {
  if (w === "tu") return h("span", { class: "act-av me", style: { width: size + "px", height: size + "px" } }, ((S.me && (S.me.nombre || S.me.usuario)) || "T")[0].toUpperCase());
  if (w === "movil") return h("span", { class: "act-av mob", style: { width: size + "px", height: size + "px" } }, icon("phone"));
  return agentLogo(w.startsWith("agente:") ? agentOf(w.slice(7)) : { logo: null }, size);
}
async function activitySheet() {
  let who = "", items = [], next = null, whos = [], open = null, loading = false;
  const sh = sheet("Actividad", h("div", { class: "muted" }, "Cargando…"), null, { wide: true, sub: "Lo que se ha cambiado y quién lo hizo" });
  const load = async (more) => {
    if (loading) return; loading = true;
    try {
      const r = await api("GET", "/api/activity?limit=60" + (who ? "&who=" + encodeURIComponent(who) : "") + (more && next ? "&before=" + next : ""));
      items = more ? items.concat(r.items) : r.items; next = r.next; whos = r.who || whos;
    } catch (e) { toast(e.message, { error: true }); }
    loading = false; draw(more);
  };
  const dayHead = (ts) => { const d = ts.slice(0, 10), t = todayISO(); return d === t ? "Hoy" : d === addDays(t, -1) ? "Ayer" : cap(dateLabel(d, { weekday: "long", day: "numeric", month: "long" })); };
  const detail = (it) => h("div", { class: "act-det" },
    (it.sends || []).length ? h("div", { class: "act-sends" }, h("div", { class: "faint" }, it.sends.length === 1 ? "Lo que trajo:" : `Los ${it.sends.length} envíos de ese día:`),
      h("ul", null, it.sends.map(([t, x]) => h("li", null, h("b", { class: "num" }, t), h("span", null, x))))) : null,
    it.detail.length ? h("div", { class: "act-kv" }, it.detail.map(([k, v]) => [h("span", { class: "faint" }, k), h("span", null, String(v))])) : null,
    it.more.length ? h("div", { class: "act-more" }, h("div", { class: "faint" }, "También, a la vez:"), h("ul", null, it.more.map((x) => h("li", null, x)))) : null,
    it.action !== "health_sync" && it.raw && Object.keys(it.raw).length ? h("details", { class: "act-raw" }, h("summary", null, "Ver los datos"), h("pre", null, JSON.stringify(it.raw, null, 2))) : null,
    h("div", { class: "faint act-when" }, `${dateLabel(it.ts.slice(0, 10), { weekday: "long", day: "numeric", month: "long" })} · ${it.ts.slice(11, 19)}`));
  const rowOf = (it) => {
    const on = open === it.id, n = it.count - 1;
    return h("div", { class: "act-row" + (on ? " on" : "") },
      h("button", { class: "act-main", onclick: () => { open = on ? null : it.id; draw(); } },
        whoAvatar(it.who),
        h("span", { class: "act-tx" }, h("span", null, h("b", null, whoName(it.who)), " ", it.text),
          h("span", { class: "faint act-sub" }, it.ts.slice(11, 16) + (n > 0 ? (it.action === "health_sync" ? ` · ${it.count} envíos (el último)` : ` · y ${n} más`) : ""))),
        h("span", { class: "act-chev" }, icon(on ? "chev" : "right"))),
      on ? detail(it) : null);
  };
  const draw = (keep = true) => {
    const body = sh.el.querySelector(".sheet-b"), top = body ? body.scrollTop : 0;
    const chips = h("div", { class: "act-chips" }, [["", "Todo"], ...whos.map((w) => [w, whoName(w)])].map(([k, l]) =>
      h("button", { class: "chip" + (who === k ? " on" : ""), onclick: () => { who = k; open = null; load(false); } }, k && k !== "tu" && k !== "movil" ? whoAvatar(k, 16) : null, l)));
    const groups = []; let last = null;
    for (const it of items) { const d = it.ts.slice(0, 10); if (d !== last) { groups.push([it.ts, []]); last = d; } groups[groups.length - 1][1].push(it); }
    sh.set("Actividad", [chips,
      items.length ? groups.map(([ts, its]) => h("div", { class: "act-day" }, h("div", { class: "sec-t" }, dayHead(ts)), its.map(rowOf)))
        : h("div", { class: "muted", style: { padding: "24px 0", textAlign: "center" } }, "Aún no hay nada aquí."),
      next ? h("div", { style: { textAlign: "center", marginTop: "10px" } }, h("button", { class: "btn sm", onclick: () => load(true) }, "Ver más")) : null],
      null, { sub: "Lo que se ha cambiado y quién lo hizo" });
    if (keep && body) body.scrollTop = top;
  };
  await load(false);
}
// Perfil (pestaña del móvil; en el ordenador, el menú de la cuenta abajo en la barra lateral)
function viewProfile() {
  if (!S.meReady) return h("div", { class: "profile" }, h("div", { class: "pf-head" }, h("span", { class: "av xl skel" }), h("div", null, h("b", { class: "skel-t" }), h("span", { class: "skel-t sm" }))));
  const name = S.me ? (S.me.nombre || S.me.usuario) : "Este dispositivo";
  const err = (p) => p.catch((e) => toast(e.message, { error: true }));
  const row = (ic, label, fn, extra, cls) => h("button", { class: "pf-row" + (cls ? " " + cls : ""), onclick: fn }, h("span", { class: "pf-ic" }, icon(ic)), h("span", { class: "grow" }, label), extra || null, cls === "danger" ? null : h("span", { class: "chev" }, icon("right")));
  return h("div", { class: "profile" },
    h("div", { class: "pf-head" }, h("span", { class: "av xl" + (S.me ? "" : " local") }, S.me ? name[0].toUpperCase() : icon("lock")),
      h("div", null, h("b", null, name), h("span", null, S.me ? "@" + S.me.usuario : "Versión local"))),
    (() => { // Un resumen: desde cuándo, días apuntados y cerrados, entrenos y el peso. Se pinta al momento con lo último
      // que se cargó (sin saltos al volver a Perfil); la primera vez, un hueco del mismo alto. Luego se actualiza si cambió.
      const box = h("div", { class: "card pf-stats" });
      pfStatsFill(box, S.pfSum);
      if (!S.pfSumT || Date.now() - S.pfSumT > 30000) { S.pfSumT = Date.now();
        api("GET", "/api/summary").then((r) => { const ch = JSON.stringify(r) !== JSON.stringify(S.pfSum); S.pfSum = r;
          document.querySelectorAll(".pf-stats").forEach((el) => { if (ch || el.classList.contains("sk")) pfStatsFill(el, r); }); })
          .catch(() => document.querySelectorAll(".pf-stats.sk").forEach((el) => el.classList.add("hidden"))); }
      return box; })(),
    h("div", { class: "card pf-list" },
      row("out", "Informe PDF", () => reportSheet()),
      S.me ? row("plug", "Conexiones", () => err(connectionsSheet()), agentConnected() ? h("span", { class: "ag-mini-list" }, S.me.agente.agents.slice(0, 3).map((t) => agentLogo(agentOf(t.agent || t.kind), 20))) : h("span", { class: "alert-dot" }, "!"), agentConnected() ? "" : "warn") : null,
      row("activity", "Actividad", () => err(activitySheet())),
      S.me ? row("bell", "Avisos", () => err(pushSheet())) : null,
      row("gear", "Ajustes", () => err(settingsSheet())),
      S.me && S.me.admin ? row("shield", "Admin", () => { location.href = "/admin"; }) : null,
      S.me ? row("flag", "Primeros pasos", () => err(welcomeSheet())) : null),
    S.me ? h("div", { class: "card pf-list" }, row("out", "Cerrar sesión", async () => { await api("POST", "/api/logout", {}); location.href = "/login"; }, null, "danger")) : null);
}
function pfStatsFill(box, r) {
  const stat = (v, l) => h("div", null, h("b", { class: "num" }, v), h("span", null, l));
  if (r === undefined || r === null) { box.classList.add("sk"); box.replaceChildren(stat("0", "días apuntados"), stat("0", "cerrados"), stat("0", "entrenos"), stat("0 kg", "desde el 1 ene")); return; }
  if (!r.since) { box.classList.add("hidden"); return; }
  box.classList.remove("hidden", "sk");
  box.replaceChildren(stat(fmt(r.days_logged), "días apuntados"), stat(fmt(r.days_closed), "cerrados"), stat(fmt(r.workouts), "entrenos"),
    r.weight_first != null && r.weight_last != null ? stat(signedKg(r.weight_last - r.weight_first) + " kg", "desde el " + dateLabel(r.since, { day: "numeric", month: "short" })) : null);
}
function drawAccount() {
  const nav = $("#nav-av"); if (nav) { nav.className = "nav-av" + (!S.meReady ? " skel" : S.me ? "" : " local"); nav.replaceChildren(!S.meReady ? "" : S.me ? (S.me.nombre || S.me.usuario)[0].toUpperCase() : icon("lock")); }
  const b = $("#btn-acct"); if (!b) return;
  if (!S.meReady) { b.replaceChildren(h("span", { class: "av skel" }), h("span", { class: "an skel-t" })); return; }
  const name = S.me ? (S.me.nombre || S.me.usuario) : "Local";
  b.replaceChildren(h("span", { class: "av" + (S.me ? "" : " local") }, S.me ? name[0].toUpperCase() : icon("lock"), S.me && !agentConnected() ? h("span", { class: "av-alert", title: "Conecta tu agente" }, "!") : null), h("span", { class: "an" }, name), icon("chev"));
}
function accountMenu() {
  const old = document.querySelector(".acct-menu"); if (old) { old.remove(); return; }
  const name = S.me ? (S.me.nombre || S.me.usuario) : "Este ordenador";
  const menu = h("div", { class: "acct-menu" },
    h("div", { class: "am-h" }, h("span", { class: "av big" + (S.me ? "" : " local") }, S.me ? name[0].toUpperCase() : icon("lock")),
      h("div", null, h("b", null, name), h("span", null, S.me ? "Sesión iniciada · @" + S.me.usuario : "Versión local (sin cuentas)"))),
    S.me ? h("button", { class: agentConnected() ? "" : "warn", onclick: () => { menu.remove(); connectionsSheet().catch((e) => toast(e.message, { error: true })); } }, icon("plug"),
      "Conexiones", agentConnected() ? h("span", { class: "ag-mini-list" }, S.me.agente.agents.slice(0, 3).map((t) => agentLogo(agentOf(t.agent || t.kind), 18))) : h("span", { class: "alert-dot" }, "!")) : null,
    h("button", { onclick: () => { menu.remove(); activitySheet().catch((e) => toast(e.message, { error: true })); } }, icon("activity"), "Actividad"),
    h("button", { onclick: () => { menu.remove(); settingsSheet().catch((e) => toast(e.message, { error: true })); } }, icon("gear"), "Ajustes"),
    S.me ? h("button", { onclick: () => { menu.remove(); welcomeSheet().catch((e) => toast(e.message, { error: true })); } }, icon("flag"), "Primeros pasos") : null,
    S.me ? h("button", { class: "danger", onclick: async () => { await api("POST", "/api/logout", {}); location.href = "/login"; } }, icon("out"), "Cerrar sesión") : null);
  document.body.append(menu);
  const r = $("#btn-acct").getBoundingClientRect();
  if (matchMedia("(min-width: 900px)").matches) { menu.style.left = r.left + "px"; menu.style.bottom = window.innerHeight - r.top + 6 + "px"; }  // barra lateral: hacia arriba
  else { menu.style.top = r.bottom + 6 + "px"; menu.style.right = Math.max(8, window.innerWidth - r.right) + "px"; }
  setTimeout(() => document.addEventListener("click", function off(e) { if (!menu.contains(e.target)) { menu.remove(); document.removeEventListener("click", off); } }), 0);
}
$("#btn-acct").addEventListener("click", (e) => { e.stopPropagation(); accountMenu(); });
// Móvil: con el teclado abierto se esconde la barra de abajo (como en Instagram)
document.addEventListener("focusin", (e) => { if (/INPUT|TEXTAREA/.test(e.target.tagName) && !/checkbox|radio|range|file|button/.test(e.target.type || "")) document.body.classList.add("kb"); });
document.addEventListener("focusout", () => setTimeout(() => { const a = document.activeElement; if (!a || !/INPUT|TEXTAREA/.test(a.tagName)) document.body.classList.remove("kb"); }, 50));
drawAccount();

document.addEventListener("keydown", (e) => {
  if (S.view !== "hoy" || S.sheetOpen || /INPUT|SELECT|TEXTAREA/.test(document.activeElement.tagName)) return;
  if (e.key === "ArrowLeft") goDay(addDays(S.date, -1));
  if (e.key === "ArrowRight") goDay(addDays(S.date, 1));
});

// En modo servidor, saber quién ha iniciado sesión (en local /api/me no existe y no pasa nada)
// Hasta saber quién es (o que es la versión local), el perfil y el avatar salen como un hueco gris, sin «Versión local»
const meReady = () => { S.meReady = true; drawAccount(); if (S.view === "perfil") render(); };
fetch("/api/me").then((r) => (r.ok ? r.json() : null)).then(async (m) => {
  if (!m || !m.usuario) return meReady();
  S.me = m; meReady(); loadPasos();
  const n = await api("GET", "/api/notes/bienvenida").catch(() => null);  // primeros pasos hasta terminarlos
  if (n && !/^hecho/.test(n.body || "")) setTimeout(() => welcomeSheet().catch(() => {}), 600);
  else setTimeout(() => pushAsk().catch(() => {}), 1500);
}).catch(() => meReady());
route();
// Service worker (para instalar la web como app). Aquí y no en el HTML: la CSP no deja scripts en línea
if ("serviceWorker" in navigator) navigator.serviceWorker.register("/sw.js").catch(() => {});


// ---------------------------------------------------------------- sueño (con reloj)
const hmDur = (m) => m == null ? "—" : `${Math.floor(m / 60)} h ${String(Math.round(m % 60)).padStart(2, "0")}`;
const slLevel = (p) => p >= 80 ? ["ok", "Bien"] : p >= 60 ? ["mid", "Normal"] : ["low", "Flojo"];
// Valor frente a lo normal en adultos: «Normal», «Bajo» o «Alto» (con su color)
const slBadge = (v, lo, hi) => v == null ? null : h("span", { class: "slb " + (v < lo ? "low" : v > hi ? "hi" : "ok") }, v < lo ? "Bajo" : v > hi ? "Alto" : "Normal");
let SLEEP_SH = null;
// nav: con ‹ › y calendario para cambiar de noche (al llegar desde Evolución); desde Hoy, solo esa noche
async function sleepSheet(date, nav) {
  const sh = SLEEP_SH && SLEEP_SH.el.isConnected ? SLEEP_SH : (SLEEP_SH = sheet("Sueño", h("div", { class: "muted" }, "Cargando…"), null, { wide: true, key: "sleep" }));
  const r = await api("GET", "/api/sleep/" + date).catch(() => null);
  const wk = r && r.semana;
  const n = r && r.noche;
  if (!n) { sh.set("Sueño", [nav ? navBar(date, (d2) => d2 <= todayISO() && sleepSheet(d2, true)) : null, h("div", { class: "card empty flat" }, h("p", { class: "muted" }, "Sin datos de sueño de esa noche."))], null, { wide: true, sub: nav ? null : dateLabel(date, { weekday: "long", day: "numeric", month: "long" }) }); return; }
  const f = n.fases_min, tot = n.dormido_min || 1, pc = (k) => Math.round(100 * f[k] / tot);
  // hipnograma: cada fase en su fila
  const NS = "http://www.w3.org/2000/svg", E = (t, a) => { const e = document.createElementNS(NS, t); for (const k in a) e.setAttribute(k, a[k]); return e; };
  const m = (t) => { const v = +t.slice(0, 2) * 60 + +t.slice(3, 5); return v < 720 ? v + 1440 : v; };
  const a0 = m(n.inicio), a1 = Math.max(a0 + 1, m(n.fin)), W = 640, H = 120, L = 70, rh = (H - 22) / 4, ROW = { awake: 0, rem: 1, light: 2, deep: 3 };
  const svg = E("svg", { viewBox: `0 0 ${W} ${H}`, class: "hyp", preserveAspectRatio: "none" });
  ["Despierto", "REM", "Ligero", "Profundo"].forEach((l, i) => { const t = E("text", { x: 0, y: rh * i + rh / 2 + 4, class: "hrt" }); t.textContent = l; svg.append(t); });
  for (const [k, s_, e_] of n.segmentos) { const x0 = L + (m(s_) - a0) / (a1 - a0) * (W - L), x1 = L + (m(e_) - a0) / (a1 - a0) * (W - L);
    svg.append(E("rect", { x: x0, y: rh * ROW[k] + 3, width: Math.max(1.5, x1 - x0), height: rh - 6, rx: 2, class: "hy " + k,
      "data-tip": `${{ awake: "Despierto", rem: "REM", light: "Ligero", deep: "Profundo" }[k]}\n${s_}–${e_} · ${Math.max(1, m(e_) - m(s_))} min` })); }
  // Tooltip a todo lo alto: cada tramo tiene una franja invisible de arriba abajo (se toca o se desliza en cualquier altura)
  for (const [k, s_, e_] of n.segmentos) { const x0 = L + (m(s_) - a0) / (a1 - a0) * (W - L), x1 = L + (m(e_) - a0) / (a1 - a0) * (W - L);
    svg.append(E("rect", { x: x0, y: 0, width: Math.max(1.5, x1 - x0), height: H - 18, class: "tz", "data-tip": `${{ awake: "Despierto", rem: "REM", light: "Ligero", deep: "Profundo" }[k]}\n${s_}–${e_} · ${Math.max(1, m(e_) - m(s_))} min` })); }
  for (const [t, al] of [[n.inicio, "start"], [n.fin, "end"]]) { const tt = E("text", { x: al === "start" ? L : W, y: H - 4, class: "hrt", "text-anchor": al }); tt.textContent = t; svg.append(tt); }
  const goal = n.objetivo_min, diff = n.dormido_min - goal, lv = slLevel(n.puntos);
  const goalRow = h("button", { class: "slgoal", onclick: () => sleepGoalSheet(goal, r.recomendado, () => { sh.close(); sleepSheet(date, nav); }) },
    h("span", null, "Objetivo"), h("b", null, hmDur(goal)), h("span", { class: "grow" }), h("small", { class: diff < -15 ? "neg" : "" }, (diff >= 0 ? "+" : "−") + hmDur(Math.abs(diff)).replace(/^0 h /, "") + (Math.abs(diff) < 60 ? " min" : "")), icon("right"));
  const eff = Math.round(100 * n.dormido_min / Math.max(1, n.en_cama_min));
  const hvB = n.hrv && n.hrv_base ? Math.round(100 * (n.hrv.media / n.hrv_base - 1)) : null;
  const mins = (x) => hmDur(x).replace(/^0 h /, "") + (x < 60 ? " min" : "");
  // Cada fila entera abre su ficha: qué es, qué significa cada valor (con el tuyo marcado) y qué lo mueve
  const prow = (k) => { const d = SLM[k], v = d.val(n), lvl = slmLevel(d, v);
    return h("button", { class: "slph", onclick: () => slmSheet(k, n) }, h("i", { class: "hy " + k }), h("span", { class: "slph-n" }, d.name, vsWeek(k, n, wk)), h("b", { class: "num" }, mins(f[k])), h("small", { class: "faint num" }, pc(k) + " %"),
      lvl ? h("span", { class: "slb " + lvl[2] }, lvl[3]) : h("span")); };
  const row = (k) => { const d = SLM[k], v = d.val(n); if (v == null) return null; const lvl = slmLevel(d, slmLv(d, n, v));
    return h("button", { class: "slr", onclick: () => slmSheet(k, n) }, h("span", null, d.name, d.sub ? h("small", null, d.sub(n)) : null, vsWeek(k, n, wk)), h("b", { class: "num" }, d.fmt(v)),
      lvl ? h("span", { class: "slb " + lvl[2] }, lvl[3]) : h("span")); };
  sh.set("Sueño", [
    nav ? navBar(date, (d2) => d2 <= todayISO() && sleepSheet(d2, true)) : null,
    h("div", { class: "slhero" }, h("div", null, h("b", { class: "num" }, hmDur(n.dormido_min)), h("span", null, `${n.inicio} → ${n.fin}`), vsWeek("inicio", n, wk)),
      h("button", { class: "slscore " + lv[0], onclick: () => slmSheet("puntos", n) }, h("b", { class: "num" }, String(n.puntos)), h("span", null, lv[1]))),
    goalRow,
    n.sin_fases ? h("div", { class: "note" }, "Tu reloj solo pasa a qué hora te acostaste y te levantaste, sin las fases (profundo, ligero, REM): por eso no salen.") : h("div", { class: "card2 slcard" }, svg),
    n.sin_fases ? null : h("div", { class: "slphases" }, ...["deep", "light", "rem", "awake"].map(prow)),
    h("div", { class: "hrb-st" }, "Durante la noche"),
    h("div", { class: "slrows" }, ...["despertares", "fc", "hrv", "resp", "spo2"].map(row)),
    (n.siestas || []).length ? h("div", { class: "hrb-st" }, "Siestas") : null,
    (n.siestas || []).length ? h("div", { class: "slrows" }, n.siestas.map((x) => { const lv = napLevel(x);
      return h("button", { class: "slr nap-r", onclick: () => napSheet(x, n, r.siestas_30d) }, h("span", null, `Siesta ${x.inicio}–${x.fin}`), h("b", { class: "num" }, mins(x.minutos)),
        h("span", { class: "slb " + lv[0] }, lv[1]), icon("right")); })) : null,
    h("div", { class: "note" }, "Las fases las estima el reloj con el movimiento y el pulso: sirven para ver tendencias, no noches sueltas.")], null,
    { wide: true, sub: nav ? null : dateLabel(date, { weekday: "long", day: "numeric", month: "long" }) });
}
// Métricas del sueño: nombre, cómo se enseña, rangos (con su fuente) y la explicación de la ficha
// Rangos: National Sleep Foundation (Ohayon 2017) para eficiencia, despertares y tiempo despierto; fases según la
// proporción habitual en adultos jóvenes (Ohayon 2004); respiración y oxígeno, valores clínicos de referencia.
const SLM = {
  puntos: { best: "Más alta, mejor.", sh: ["0–59", "60–74", "75–89", "90–100"], src: "Fórmula de Salud: duración frente a tu objetivo, ratos despierto, regularidad y fases.", name: "Puntuación", val: (n) => n.puntos, fmt: (v) => String(v), lv: [[0, 59, "low", "Mal", "0–59"], [60, 74, "mid", "Regular", "60–74"], [75, 89, "ok", "Bien", "75–89"], [90, 100, "ok", "Muy bien", "90–100"]],
    what: (n) => `Resume la noche de 0 a 100: duración frente a tu objetivo (${n.partes.duracion} de 45), ratos despierto (${n.partes.continuidad} de 25), acostarte a tu hora de siempre (${n.partes.regularidad} de 20) y profundo + REM (${n.partes.fases} de 10).`,
    move: "Lo que más pesa es dormir tus horas. Después, no despertarte mucho y mantener la hora de acostarte." },
  deep: { best: "Mejor en Normal o por encima.", sh: ["< 13 %", "13–23 %", "> 23 %"], src: "Carskadon y Dement, proporción normal de cada fase en adultos jóvenes (sueño profundo 13–23 %).", name: "Profundo", val: (n) => Math.round(100 * n.fases_min.deep / Math.max(1, n.dormido_min)), fmt: (v) => v + " %", lv: [[0, 12, "low", "Bajo", "menos del 13 %"], [13, 23, "ok", "Normal", "13–23 %"], [24, 100, "hi", "Alto", "más del 23 %"]],
    what: () => "La fase en la que más se recupera el cuerpo: baja el pulso, se repara el músculo y se fija lo aprendido. Se concentra en la primera mitad de la noche.",
    move: "Lo bajan el alcohol, cenar tarde y fuerte, el calor y los horarios irregulares. Lo sube el ejercicio (no justo antes de dormir)." },
  light: { best: "Mejor en Normal: si sube, suele ser porque faltan profundo o REM.", sh: ["< 47 %", "47–60 %", "> 60 %"], src: "Carskadon y Dement: N1 (2–5 %) + N2 (45–55 %) en adultos jóvenes.", name: "Ligero", val: (n) => Math.round(100 * n.fases_min.light / Math.max(1, n.dormido_min)), fmt: (v) => v + " %", lv: [[0, 46, "low", "Bajo", "menos del 47 %"], [47, 60, "ok", "Normal", "47–60 %"], [61, 100, "hi", "Alto", "más del 60 %"]],
    what: () => "La fase de paso entre las demás y la mayor parte de la noche. También descansa.",
    move: "Sube cuando bajan el profundo o el REM (alcohol, ruido, una noche corta)." },
  rem: { best: "Mejor en Normal o por encima.", sh: ["< 20 %", "20–25 %", "> 25 %"], src: "Carskadon y Dement, proporción normal de REM en adultos jóvenes (20–25 %).", name: "REM", val: (n) => Math.round(100 * n.fases_min.rem / Math.max(1, n.dormido_min)), fmt: (v) => v + " %", lv: [[0, 19, "low", "Bajo", "menos del 20 %"], [20, 25, "ok", "Normal", "20–25 %"], [26, 100, "hi", "Alto", "más del 25 %"]],
    what: () => "Cuando se sueña. Ayuda a la memoria y al ánimo. Se concentra al final de la noche, por eso es lo primero que se pierde al dormir poco.",
    move: "Lo reducen el alcohol (mucho), despertarse antes de tiempo y algunos medicamentos. Tras noches cortas, el cuerpo recupera REM." },
  awake: { best: "Cuanto menos, mejor.", sh: ["≤ 20 min", "21–50", "> 50"], src: "National Sleep Foundation, indicadores de calidad del sueño (Ohayon y cols., 2017).", name: "Despierto", val: (n) => n.fases_min.awake, fmt: (v) => v + " min", lv: [[0, 20, "ok", "Normal", "hasta 20 min"], [21, 50, "mid", "Algo alto", "21–50 min"], [51, 999, "low", "Alto", "más de 50 min"]],
    what: () => "Minutos despierto entre que te dormiste y te levantaste. Incluye despertares cortos que no se recuerdan.",
    move: "Lo suben el alcohol, la cafeína por la tarde, ir al baño (beber mucho al final del día), el ruido y la luz." },
  eficiencia: { best: "Más alta, mejor.", sh: ["< 75 %", "75–84 %", "≥ 85 %"], src: "National Sleep Foundation (Ohayon y cols., 2017).", name: "Eficiencia", sub: () => "dormido del tiempo en la cama", val: (n) => Math.round(100 * n.dormido_min / Math.max(1, n.en_cama_min)), fmt: (v) => v + " %",
    lv: [[0, 74, "low", "Baja", "menos del 75 %"], [75, 84, "mid", "Regular", "75–84 %"], [85, 100, "ok", "Buena", "85 % o más"]],
    what: (n) => `Dormido del tiempo en la cama: ${hmDur(n.dormido_min)} de ${hmDur(n.en_cama_min)}. El reloj cuenta desde que te duermes, así que suele salir alta.`,
    move: "La bajan los ratos despierto. Ayuda ir a la cama con sueño y no quedarse en ella despierto mucho rato." },
  despertares: { best: "Cuantos menos, mejor.", sh: ["0–1", "2–3", "4 o más"], src: "National Sleep Foundation, indicadores de calidad del sueño (Ohayon y cols., 2017).", name: "Despertares", sub: (n) => `${n.despertares_largos ?? "—"} de más de 5 min`, val: (n) => n.despertares, lvv: (n) => n.despertares_largos ?? null, fmt: (v) => String(v),
    lv: [[0, 1, "ok", "Normal", "0 o 1 de más de 5 min"], [2, 3, "mid", "Algunos", "2 o 3 de más de 5 min"], [4, 99, "low", "Muchos", "4 o más de más de 5 min"]],
    what: (n) => `Te despertaste ${n.despertares} veces; ${n.despertares_largos ?? "—"} de más de 5 min. Solo cuentan esos: los cortos casi nunca se recuerdan y son normales.`,
    move: "Alcohol, cafeína, ir al baño, calor, ruido, estrés." },
  fc: { best: "Más bajas, mejor (dentro de lo normal).", sh: ["< 40", "40–70", "> 70"], src: "Sleep Foundation y Cleveland Clinic: dormido el pulso baja respecto al reposo; 40–70 lpm en adultos sanos.", name: "Pulsaciones", sub: (n) => n.fc ? `mín. ${fmt(n.fc.min)}` : "", val: (n) => n.fc ? Math.round(n.fc.media) : null, fmt: (v) => v + " lpm", lv: [[0, 39, "low", "Bajas", "menos de 40 lpm"], [40, 70, "ok", "Normal", "40–70 lpm"], [71, 300, "hi", "Altas", "más de 70 lpm"]],
    what: () => "Pulsaciones medias dormido. Lo útil es compararlas contigo: varias por encima de lo habitual indican que el cuerpo no ha descansado.",
    move: "Las suben el alcohol (mucho), cenar tarde, entrenar muy duro ese día, el calor y ponerse enfermo." },
  hrv: { best: "Por encima de tu media, mejor; por debajo, peor.", sh: ["< −10 %", "±10 %", "> +10 %"], src: "No hay un rango general (depende de cada persona): se compara contigo, como hacen Oura o Whoop. El ±10 % es el criterio de Salud.", name: "HRV", sub: (n) => n.hrv_base ? `tu media ${fmt(n.hrv_base)} ms` : "tu media sale con 3 noches", val: (n) => n.hrv ? Math.round(n.hrv.media) : null, fmt: (v) => v + " ms",
    rel: (n) => n.hrv && n.hrv_base ? Math.round(100 * (n.hrv.media / n.hrv_base - 1)) : null, lv: [[-999, -11, "low", "Baja", "más de un 10 % por debajo de tu media"], [-10, 10, "ok", "Normal", "±10 % de tu media"], [11, 999, "hi", "Alta", "más de un 10 % por encima"]],
    what: (n) => `Cuánto varía el tiempo entre latidos. Cada persona tiene la suya, así que se compara con tu media${n.hrv_base ? ` (${fmt(n.hrv_base)} ms)` : ""}: por encima, descansado; por debajo, cansancio, estrés, alcohol o enfermedad.`,
    move: "La bajan el alcohol, dormir poco, entrenar muy duro y el estrés. La suben dormir bien, la constancia y la forma aeróbica." },
  resp: { best: "Lo bueno es que esté en Normal y estable.", sh: ["< 12", "12–20", "> 20"], src: "Sleep Foundation: 12–20 respiraciones por minuto en adultos.", name: "Respiración", val: (n) => n.resp ? Math.round(n.resp.media * 10) / 10 : null, fmt: (v) => fmt(v, 1) + " rpm", lv: [[0, 11.9, "low", "Baja", "menos de 12 rpm"], [12, 20, "ok", "Normal", "12–20 rpm"], [20.1, 99, "hi", "Alta", "más de 20 rpm"]],
    what: () => "Respiraciones por minuto dormido. Suele ser muy estable de una noche a otra en cada persona.",
    move: "Si sube varias noches seguidas sin motivo, puede ser el principio de un catarro o fiebre." },
  spo2: { best: "Más alto, mejor.", sh: ["< 90 %", "90–94 %", "≥ 95 %"], src: "Sleep Foundation: 95–100 % es lo normal; por debajo del 90 %, bajo.", name: "Oxígeno (SpO₂)", sub: (n) => n.spo2 ? `mín. ${fmt(n.spo2.min)} %` : "", val: (n) => n.spo2 ? Math.round(n.spo2.media) : null, fmt: (v) => v + " %", lv: [[0, 89, "low", "Bajo", "menos del 90 %"], [90, 94, "mid", "Algo bajo", "90–94 %"], [95, 100, "ok", "Normal", "95 % o más"]],
    what: () => "Oxígeno en sangre medido en la muñeca. Bajadas sueltas durante la noche son normales (y el reloj falla si te mueves).",
    move: "Si la media sale baja muchas noches o con ronquidos fuertes y cansancio de día, coméntalo con el médico (puede ser apnea)." },
};
// Despertares: el resumen en tres cifras, la noche con cada despertar marcado en su sitio (los de más de 5 min, más altos)
// y la lista con la hora y lo que duró (el reloj da minutos enteros)
// Barras de un periodo (Evolución → Sueño): una por día, el valor encima si caben, primera y última fecha debajo
function periodBars(xs, fmtV, cls, onTap, tipLbl) {
  const mx = Math.max(1, ...xs.map((x) => x.v || 0)), few = xs.length <= 10;
  return h("div", { class: "pbar" + (cls ? " " + cls : "") }, h("div", { class: "pbar-c" }, xs.map((x) => h(onTap ? "button" : "div", { class: "pbar-d", onclick: onTap ? () => onTap(x.fecha) : null, "data-tip": `${dateLabel(x.fecha, { weekday: "long", day: "numeric", month: "short" })}\n${tipLbl || ""}${x.v == null ? "—" : fmtV(x.v)}` },
      few ? h("small", { class: "num" }, x.v ? fmtV(x.v) : "") : null, h("i", { style: { height: x.v ? Math.max(4, 100 * x.v / mx) + "%" : "2px" } })))),
    h("div", { class: "slst-x faint" }, h("span", null, dateLabel(xs[0].fecha, { day: "numeric", month: "short" })), h("span", null, dateLabel(xs[xs.length - 1].fecha, { day: "numeric", month: "short" }))));
}
// La noche frente a tu semana (media de las 7 anteriores): solo cuando se sale bastante, para no llenar la ficha.
// Peor que lo tuyo, en naranja; mejor, en gris.
function vsWeek(k, n, wk) {
  if (!wk) return null;
  const line = (txt, bad) => h("small", { class: "vsw" + (bad ? " bad" : "") }, txt);
  const mm = (t) => { const v = +t.slice(0, 2) * 60 + +t.slice(3, 5); return v < 720 ? v + 1440 : v; }, dm = (x) => hmDur(Math.round(Math.abs(x))).replace(/^0 h /, "") + (Math.abs(x) < 60 ? " min" : "");
  if (k === "inicio" && wk.inicio_min != null) { const d = mm(n.inicio) - wk.inicio_min; return Math.abs(d) >= 45 ? line(`${dm(d)} más ${d > 0 ? "tarde" : "temprano"} que tu semana`, d > 0) : null; }
  if ((k === "deep" || k === "rem") && wk[k] != null) { const d = (n.fases_min[k] || 0) - wk[k]; return Math.abs(d) >= 20 && Math.abs(d) >= 0.25 * wk[k] ? line(`${d > 0 ? "↑" : "↓"} ${dm(d)} ${d > 0 ? "más" : "menos"} que tu semana`, d < 0) : null; }
  if (k === "despertares" && wk.despertares != null && n.despertares_largos != null) { const d = n.despertares_largos - wk.despertares; return d >= 2 ? line(`${Math.round(d)} más que tu semana`, true) : null; }
  if (k === "fc" && wk.fc != null && n.fc) { const d = n.fc.media - wk.fc; return Math.abs(d) >= 5 ? line(`${d > 0 ? "↑" : "↓"} ${Math.round(Math.abs(d))} lpm ${d > 0 ? "más alto" : "más bajo"} que tu semana`, d > 0) : null; }
  return null;
}
function wakeList(n) {
  const L = n.despertares_lista || [];
  if (!L.length) return null;
  const tot = L.reduce((a, x) => a + x[1], 0), nl = L.filter((x) => x[1] >= 5).length;
  const mm = (t) => { const v = +t.slice(0, 2) * 60 + +t.slice(3, 5); return v < 720 ? v + 1440 : v; };
  const a0 = mm(n.inicio), a1 = Math.max(a0 + 1, mm(n.fin)), pos = (t) => 100 * (mm(t) - a0) / (a1 - a0);
  const dur = (m) => (m < 1 ? "< 1" : fmt(m)) + " min";
  return h("div", { class: "wk2" },
    h("div", { class: "wk2-s" }, ...[[dur(tot), "despierto en total"], [String(nl), "de más de 5 min"]].map(([v, l]) =>
      h("div", null, h("b", { class: "num" }, v), h("span", null, l)))),
    h("div", { class: "wk2-t" }, h("div", { class: "wk2-line" }, L.map(([t, m]) => h("i", { class: m >= 5 ? "long" : "", style: { left: pos(t) + "%", width: Math.max(0.8, 100 * m / (a1 - a0)) + "%" }, "data-tip": `Despierto a las ${t}\n${dur(m)}${m >= 5 ? " · largo" : ""}` }))),
      h("div", { class: "wk2-x faint num" }, h("span", null, n.inicio), h("span", null, n.fin))),
    h("div", { class: "wk2-l" }, L.map(([t, m]) => h("div", { class: "wk2-r" }, h("span", { class: "num" }, t), h("b", { class: "num" }, dur(m)), m >= 5 ? h("span", { class: "slb mid" }, "Largo") : null))));
}
// Siesta: cómo de larga y a qué hora (lo que importa para notarla bien y que no quite sueño por la noche)
const napLevel = (x) => x.minutos <= 30 ? ["ok", "Corta"] : x.minutos <= 90 ? ["mid", "Larga"] : ["low", "Muy larga"];
function napSheet(x, n, sum) {
  const f = x.fases_min, lv = napLevel(x);
  const tot = f ? (f.deep + f.light + f.rem) || 1 : 1;
  const mm = (t) => +t.slice(0, 2) * 60 + +t.slice(3, 5);
  const awake = n && n.fin ? mm(x.inicio) - mm(n.fin) : null;  // cuánto llevabas despierto desde que te levantaste
  const kv = (l, v, b) => h("div", { class: "nap-kv" }, h("span", null, l), h("b", { class: "num" }, v), b || h("span"));
  sheet("Siesta", [
    h("div", { class: "slm-hero" }, h("b", { class: "num" }, x.minutos < 60 ? x.minutos + " min" : hmDur(x.minutos)), h("span", { class: "slb " + lv[0] }, lv[1])),
    h("div", { class: "nap-kvs" },
      kv("Hora", `${x.inicio}–${x.fin}`),
      f ? ["deep", "light", "rem"].filter((k) => f[k]).map((k) => kv({ deep: "Profundo", light: "Ligero", rem: "REM" }[k], `${f[k]} min`, h("small", { class: "faint num" }, Math.round(100 * f[k] / tot) + " %"))) : null,
      f && f.awake ? kv("Despierto", `${f.awake} min`) : null,
      x.fc ? kv("Pulsaciones", `${x.fc} lpm`) : null,
      awake != null && awake > 0 ? kv("Despierto antes", hmDur(awake).replace(/^0 h /, ""), h("small", { class: "faint" }, `desde las ${n.fin}`)) : null,
      null),
    h("div", { class: "hrb-st" }, "Lo recomendado"),
    lvBlock([["ok", "Corta", "hasta 30 min"], ["mid", "Larga", "30–90 min"], ["low", "Muy larga", "más de 90"]], lv[1], lvPos([[0, 30], [31, 90], [91, 999]], x.minutos), x.minutos + " min", "Mejor corta: hasta 30 min."),
    h("p", { class: "slm-p" }, lv[1] === "Corta" ? "Corta: despejas sin quedarte aturdido." : lv[1] === "Larga" ? "Larga: entras en sueño profundo y al despertar cuesta más." : "Muy larga: puede quitarte sueño por la noche."),
    h("p", { class: "slm-p faint" }, "No cuenta en la puntuación de la noche ni en la recuperación."),
    h("p", { class: "slm-src" }, "Fuente: Mayo Clinic, «Napping: do's and don'ts for healthy adults».")], null, { key: "slm" });
}
// Rangos de una ficha (Bajo / Normal / Alto…): [[clase, nombre, rango]] y el tuyo marcado.
// LVS elige el diseño mientras se prueban: "lista" (filas como el resto de la ficha), "barra" (escala por tramos) o "caja" (el anterior)
// Escala por tramos con una raya donde estás tú (y tu valor encima); debajo de cada tramo, su nombre y un texto breve.
// L: [[clase, nombre, breve]]; cur: el nombre del tuyo; pos: 0–1 a lo largo de la escala (o null); val: tu valor, ya con su unidad
function lvBlock(L, cur, pos, val, best) {
  return h("div", { class: "lvb" + (best ? " has-best" : "") }, h("div", { class: "lvb-bar" }, L.map(([c, l]) => h("i", { class: c + (cur === l ? " on" : "") })),
      pos != null ? h("u", { class: pos > 0.85 ? "r" : pos < 0.15 ? "l" : "", style: { left: `${Math.max(1, Math.min(99, pos * 100))}%` } }, val ? h("small", { class: "num" }, val) : null) : null),
    h("div", { class: "lvb-x", style: { gridTemplateColumns: `repeat(${L.length}, minmax(0, 1fr))` } }, L.map(([c, l, t]) => h("div", { class: cur === l ? "on" : "" }, h("b", null, l), h("span", { class: "num" }, t)))),
    best ? h("p", { class: "lvb-best" }, best) : null);
}
// Dónde cae un valor en la escala: tramos de igual ancho; en los abiertos (primero y último) se toma el ancho del vecino
function lvPos(R, v) {
  if (v == null || !R.length) return null;
  const n = R.length, i = Math.max(0, R.findIndex(([a, b]) => v <= b)), k = i < 0 ? n - 1 : i;
  const [a, b] = R[k], w = (x) => x[1] - x[0];
  let f;
  if (k === 0 && n > 1) f = 1 - Math.min(1, (R[1][0] - v) / Math.max(1, w(R[1])));
  else if (k === n - 1 && n > 1) f = Math.min(1, (v - a) / Math.max(1, w(R[n - 2])));
  else f = (v - a) / Math.max(0.5, b - a);
  return (k + Math.max(0, Math.min(1, f))) / n;
}
const slmLv = (d, n, v) => d.lvv ? d.lvv(n) : d.rel ? d.rel(n) : v;
const slmLevel = (d, v) => { if (v == null || !d.lv) return null; return d.lv.find(([a, b]) => v >= a && v <= b) || null; };
function slmSheet(k, n) {
  const d = SLM[k], v = d.val(n), rel = d.rel ? d.rel(n) : null, lvl = slmLevel(d, slmLv(d, n, v));
  sheet(d.name, [
    h("div", { class: "slm-hero" }, h("b", { class: "num" }, v == null ? "—" : d.fmt(v)), lvl ? h("span", { class: "slb " + lvl[2] }, lvl[3]) : null, d.rel && rel != null ? h("span", { class: "faint" }, `${rel > 0 ? "+" : ""}${rel} % frente a tu media`) : null),
    k === "despertares" ? wakeList(n) : null,
    d.lv ? (() => { const lvv = slmLv(d, n, v);
      return lvBlock(d.lv.map(([a, b, c, l, t], i) => [c, l, (d.sh || [])[i] || t]), lvl && lvl[3], lvPos(d.lv.map(([a, b]) => [a, b]), lvv),
        d.rel ? `${lvv > 0 ? "+" : ""}${lvv} %` : k === "despertares" ? `${lvv} de más de 5 min` : d.fmt(v), d.best); })() : null,
    h("p", { class: "slm-p" }, d.what(n)),
    d.move ? h("p", { class: "slm-p faint" }, d.move) : null,
    d.src ? h("p", { class: "slm-src" }, "Fuente: " + d.src) : null], null, { key: "slm" });
}
function sleepGoalSheet(goal, rec, done) {
  let v = goal;
  const inp = h("input", { class: "num", value: hmDur(v).replace(" h ", ":"), inputMode: "numeric", "aria-label": "Horas" });
  const setV = (x) => { v = Math.max(300, Math.min(660, x)); inp.value = hmDur(v).replace(" h ", ":"); };
  inp.addEventListener("change", () => { const [hh, mm] = inp.value.split(/[:h ]+/).map(Number); if (hh >= 0) setV(hh * 60 + (mm || 0)); });
  const sh = sheet("Objetivo de sueño", [
    h("div", { class: "n-amt" }, stepperEl(inp, (d) => setV(v + 15 * d)), h("div", { class: "n-unit static" }, h("span", null, "horas por noche"))),
    rec ? h("div", { class: "slrec" }, h("div", { class: "grow" }, h("b", null, `Recomendado: ${hmDur(rec.min)}`),
      h("span", null, `Lo que duermes cuando puedes alargar: media de ${rec.noches} noches de fin de semana o en las que te levantaste más tarde de lo normal.`)),
      h("button", { class: "btn sm", onclick: () => setV(rec.min) }, "Usar"))
      : h("div", { class: "note" }, "Con unas semanas de noches, se recomienda según lo que duermes cuando puedes alargar (fines de semana y días que te levantas más tarde)."),
    h("div", { class: "note" }, "Adultos: 7–9 h.")],
    [h("span", { class: "grow" }), h("button", { class: "btn primary", onclick: async () => { await act(() => api("PUT", "/api/sleep/goal", { min: v }), "Guardado"); sh.close(); done && done(); } }, "Guardar")]);
}


// ---------------------------------------------------------------- avisos al móvil (Web Push)
const b64u = (s) => { const p = "=".repeat((4 - (s.length % 4)) % 4), r = atob((s + p).replace(/-/g, "+").replace(/_/g, "/")); return Uint8Array.from([...r].map((c) => c.charCodeAt(0))); };
async function pushSub() { const reg = await navigator.serviceWorker.ready; return reg.pushManager.getSubscription(); }
function pushParamSheet(k, v, save) {
  const a = v.ajustes, hora = h("input", { class: "input", type: "time", value: a.hora });
  const num = a.dias != null ? h("input", { class: "input num", inputMode: "numeric", value: String(a.dias) }) : a.faltan != null ? h("input", { class: "input num", inputMode: "numeric", value: String(a.faltan) }) : null;
  const sh = sheet(v.titulo, [h("div", { class: "cy-grid2" }, field("Hora", hora),
    num ? field(a.dias != null ? "Si hace (días) sin pesarte" : "Si te faltan (pasos)", num) : h("span"))],
    [h("span", { class: "grow" }), h("button", { class: "btn primary", onclick: async () => {
      const b = { [k + "_hora"]: hora.value };
      if (num) b[k + (a.dias != null ? "_dias" : "_faltan")] = parseNum(num.value);
      try { await save(b); sh.close(); } catch (e) { toast(e.message, { error: true }); } } }, "Guardar")], { center: true });
}
// Activar los avisos en este dispositivo (pide permiso, se suscribe y lo guarda). Devuelve true si quedan activados.
const pushCan = () => "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
async function pushOn(clave) {
  if ((await Notification.requestPermission()) !== "granted") return false;
  const reg = await navigator.serviceWorker.ready;
  const s_ = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64u(clave || (await api("GET", "/api/push")).clave) });
  await api("POST", "/api/push/subscribe", { sub: s_.toJSON(), ua: navigator.userAgent });
  return true;
}
// Prueba (para depurar; luego irá en el panel de administración): dice qué ha respondido el servicio de avisos de cada dispositivo
async function pushTest() {
  const r = await api("POST", "/api/push/test", {});
  const bad = (r.dispositivos || []).filter((x) => !x.ok);
  if (!bad.length) return toast(r.enviados ? `Aviso enviado a ${r.enviados} dispositivo${r.enviados > 1 ? "s" : ""}` : "No hay dispositivos con avisos");
  const svc = (x) => /apple/.test(x.servicio) ? "Apple" : /google/.test(x.servicio) ? "Google" : /mozilla/.test(x.servicio) ? "Mozilla" : x.servicio;
  toast(bad.map((x) => `${svc(x)}: ${x.codigo || "sin conexión"}${x.motivo ? " · " + x.motivo.slice(0, 80) : ""}`).join(" · ") + (r.enviados ? ` (${r.enviados} bien)` : ""), { error: true });
}
async function pushSheet() {
  const d = await api("GET", "/api/push");
  const can = pushCan();
  const sub = can ? await pushSub().catch(() => null) : null;
  const sh = sheet("Avisos", [], null, { sub: "Llegan aunque la app esté cerrada" });
  const draw = (on) => {
    // Los que tienen hora (y umbral) se cambian pulsando en el texto
    const sw = (k, v) => h("div", { class: "pf-sw" + (on ? "" : " off") },
      v.ajustes ? h("button", { class: "grow pf-cfg", onclick: () => pushParamSheet(k, v, async (nv) => { d.avisos = (await api("PUT", "/api/push", nv)).avisos; draw(on); }) },
        h("b", null, v.titulo), h("span", null, v.cuando, "\u00a0›")) : h("span", { class: "grow pf-cfg" }, h("b", null, v.titulo), h("span", null, v.cuando)),
      h("input", { type: "checkbox", class: "mv-sw", checked: v.on, disabled: !on, "aria-label": v.titulo, onchange: async (e) => { v.on = e.target.checked; await act(() => api("PUT", "/api/push", { [k]: e.target.checked })); } }));
    const denied = can && Notification.permission === "denied";
    const state = !can ? "Este navegador no admite avisos. En iPhone: añade la web a la pantalla de inicio y ábrela desde ahí."
      : denied ? "Bloqueados: actívalos en los ajustes del navegador o del móvil." : on ? "Activados" : "Desactivados";
    sh.set("Avisos", [
      h("div", { class: "pf-dev" + (on ? " on" : "") },
        h("span", { class: "pf-ic" }, icon("bell")),
        h("div", { class: "grow" }, h("b", null, "En este dispositivo"), h("span", null, state)),
        can && !denied ? h("button", { class: "btn sm" + (on ? "" : " primary"), onclick: async () => {
          try {
            if (on) { const s_ = await pushSub(); if (s_) { await api("POST", "/api/push/unsubscribe", { endpoint: s_.endpoint }); await s_.unsubscribe(); } draw(false); return; }
            draw(await pushOn(d.clave));
          } catch (e) { toast(e.message, { error: true }); }
        } }, on ? "Desactivar" : "Activar") : null),
      on ? h("button", { class: "btn sm pf-test", onclick: () => pushTest().catch((e) => toast(e.message, { error: true })) }, "Mandar un aviso de prueba") : null,
      h("div", { class: "sec-t" }, "Qué avisos"),
      h("div", { class: "pf-sws" }, Object.entries(d.avisos).map(([k, v]) => sw(k, v))),
      h("div", { class: "note" }, (d.dispositivos > (on ? 1 : 0) ? `Activados también en ${d.dispositivos - (on ? 1 : 0)} dispositivo(s) más. ` : "") + "Cada aviso se decide en el momento: si ya está apuntado, no llega.")]);
  };
  draw(!!sub);
}
// Una sola vez: si este dispositivo puede recibir avisos y no los tiene, se pregunta. La respuesta (sí o no) se guarda en
// tu cuenta (nota «avisos_pregunta») y ya no vuelve a salir; se pueden cambiar cuando quieras en Perfil → Avisos.
async function pushAsk() {
  if (!pushCan() || Notification.permission === "denied" || S.sheetOpen) return;
  if (/iPhone|iPad/.test(navigator.userAgent) && !navigator.standalone && !matchMedia("(display-mode: standalone)").matches) return;  // en iPhone solo desde la pantalla de inicio
  if (await pushSub().catch(() => null)) return;
  const n = await api("GET", "/api/notes/avisos_pregunta").catch(() => null);
  if (!n || (n.body || "").trim()) return;
  const save = (v) => api("PUT", "/api/notes/avisos_pregunta", { body: v + " " + todayISO() }).catch(() => {});
  const sh = sheet("¿Activar los avisos?", [
    h("div", { class: "pf-ask" }, h("span", { class: "pf-ic big" }, icon("bell")),
      h("p", null, "Te avisa la app aunque esté cerrada: la píldora y los suplementos a su hora, un entreno del reloj sin subir a Hevy y los días sin cerrar."),
      h("p", { class: "faint sm" }, "Solo si hace falta: si ya lo has apuntado, no llega. Puedes elegir cuáles o quitarlos en Perfil → Avisos."))],
    [h("button", { class: "btn ghost", onclick: async () => { await save("no"); sh.close(); } }, "Ahora no"), h("span", { class: "grow" }),
      h("button", { class: "btn primary", onclick: async () => {
        try { const ok = await pushOn(); await save(ok ? "sí" : "no"); sh.close(); toast(ok ? "Avisos activados" : "Sin permiso para avisar: puedes activarlos en Perfil → Avisos", { error: !ok }); }
        catch (e) { toast(e.message, { error: true }); }
      } }, "Activar")], { center: true });
}


// ---------------------------------------------------------------- ciclo
// Tres modos (Ajustes → Ciclo): sin anticonceptivo (regla prevista y días fértiles estimados), píldora (día del blíster,
// «Tomada» y el sangrado en el descanso) u otro (solo sangrado y síntomas). Lo de cada día (sangrado, síntomas, ánimo…)
// se apunta en su ficha; nada es obligatorio y el cierre del día no pregunta nada (solo recuerda la píldora si falta).
const CY_FLOW = [["nada", "Nada"], ["manchado", "Manchado"], ["ligero", "Ligero"], ["medio", "Medio"], ["abundante", "Abundante"]];
const CY_MOOD = [["bien", "Bien"], ["irritable", "Irritable"], ["triste", "Triste"], ["ansiosa", "Ansiosa"]];
const CY_SEX = [["no", "No"], ["protegida", "Con protección"], ["sin_proteccion", "Sin protección"]];
const CY_TEST = [["ovulacion_pos", "Ovulación +"], ["ovulacion_neg", "Ovulación −"], ["embarazo_pos", "Embarazo +"], ["embarazo_neg", "Embarazo −"]];
const CY_FASE = { regla: "regla", folicular: "fase folicular", fertil: "días fértiles (estimados)", lutea: "fase lútea" };
const CY_BLEED = ["ligero", "medio", "abundante"];
const dShort = (d) => dateLabel(d, { day: "numeric", month: "short" }).replace(".", "");
const dWk = (d) => dateLabel(d, { weekday: "short", day: "numeric", month: "short" }).replace(/\./g, "");
// Lo principal en una línea: «Día 18 · regla en 12–14 días», «Píldora · día 17 de 21», «Descanso · vuelves el lun 8»…
function cycHead(c) {
  const p = c.pildora, pr = c.prediccion;
  const rel = (d) => relTo(c.hoy || todayISO(), d);  // «en 4 días» desde el día que se está viendo
  if (c.metodo === "pildora") {
    const s = p && p.estado;
    if (!s) return { big: "Píldora", sub: "Configúrala en Ajustes → Ciclo", right: null };
    if (s.antes) return { big: "Píldora", sub: `empiezas el ${dWk(s.empieza)}`, right: null };
    if (s.descanso) return { big: "Descanso", sub: `día ${s.dia - s.on} de ${s.off} · sangrado esperado`, right: ["Vuelves a tomarla", rel(s.siguiente), dWk(s.siguiente)] };
    return { big: `Día ${s.dia}`, sub: `de ${s.on} de toma · píldora ${p.pauta}`, right: s.off ? ["Descanso", rel(s.descanso_desde), `${dWk(s.descanso_desde)} – ${dWk(s.descanso_hasta)}`] : null };
  }
  if (!pr) return { big: "Ciclo", sub: "Apunta tu regla para empezar", right: null };
  if (pr.en_regla) return { big: `Regla · día ${pr.dia}`, sub: "apúntala hasta que termine", right: null };
  if (pr.retraso) return { big: `Día ${pr.dia}`, sub: `del ciclo · retraso de ${pr.retraso} día${pr.retraso > 1 ? "s" : ""}`, right: ["Regla prevista", `hace ${pr.retraso} día${pr.retraso > 1 ? "s" : ""}`, dShort(pr.proxima)] };
  const a = Math.max(0, pr.en_dias - (daysBetween(pr.desde, pr.proxima))), b = pr.en_dias + daysBetween(pr.proxima, pr.hasta);
  return { big: `Día ${pr.dia}`, sub: `del ciclo · ${CY_FASE[pr.fase]}`, right: ["Próxima regla", a === b ? `en ${a} días` : `en ${a}–${b} días`, `${dShort(pr.desde)} – ${dShort(pr.hasta)}`] };
}
const relTo = (base, d) => { const n = daysBetween(base, d); return n <= 0 ? (base === todayISO() ? "hoy" : "ese día") : n === 1 ? (base === todayISO() ? "mañana" : "al día siguiente") : `en ${n} días`; };
const rel = (d) => relTo(todayISO(), d);
// Estado de cada día para el calendario: regla apuntada, manchado, prevista, fértil; con píldora, toma o descanso
function cycDayState(c, d) {
  const x = c.dias[d], pr = c.prediccion, p = c.pildora;
  const cls = [];
  if (x && CY_BLEED.includes(x.flow)) cls.push("cy-bl");
  else if (x && x.flow === "manchado") cls.push("cy-sp");
  else if (c.metodo === "pildora" && p && p.inicio && p.pauta) {
    const [on, off] = p.pauta.split("+").map(Number), k = daysBetween(p.inicio, d);
    if (k >= 0) cls.push(k % (on + off) >= on ? "cy-rest" : "cy-take");
  } else if (pr) {
    const rl = Math.round(c.stats.regla_media || 5);
    if (d > todayISO() && d >= pr.desde && d <= addDays(pr.hasta, rl - 1)) cls.push("cy-pred");
    if (pr.fertil && d >= pr.fertil[0] && d <= pr.fertil[1] && !cls.length) cls.push("cy-fer");
  }
  if (x && ((x.symptoms || []).length || x.mood || x.note || x.sex || x.test)) cls.push("cy-dot");
  return cls;
}
// Con la píldora: qué tocaba ese día (toma o descanso) y si se tomó (para el calendario y la ficha del día)
function cycPillDay(c, d) {
  const p = c.pildora; if (c.metodo !== "pildora" || !p || !p.inicio || !p.pauta) return null;
  const [on, off] = p.pauta.split("+").map(Number), k = daysBetween(p.inicio, d);
  if (k < 0) return null;
  const take = !off || k % (on + off) < on;
  return { take, tomada: (p.tomadas || []).includes(d) };
}
function cycCalendar(c, month, onDay, sel) {
  const t = todayISO(), m0 = month + "-01", dow = (iso) => (new Date(iso + "T12:00").getDay() + 6) % 7;
  const first = addDays(m0, -dow(m0)), g = h("div", { class: "cy-cal" }, ["L", "M", "X", "J", "V", "S", "D"].map((x) => h("span", { class: "cy-wd" }, x)));
  for (let i = 0; i < 42; i++) {
    const d = addDays(first, i);
    if (i >= 35 && d.slice(0, 7) !== month) break;
    const cls = cycDayState(c, d), out = d.slice(0, 7) !== month, pd = cycPillDay(c, d);
    // con la píldora: un check si la tomaste ese día; si tocaba y no está marcada, un punto rojo
    const mark = pd && pd.take && d <= t ? h("i", { class: "cy-pm " + (pd.tomada ? "ok" : d < t ? "miss" : "") }) : null;
    g.append(h("button", { type: "button", class: "cy-d " + cls.join(" ") + (d === t ? " today" : "") + (d === sel ? " sel" : "") + (out ? " out" : "") + (d > t ? " fut" : ""),
      disabled: d > t, onclick: () => onDay(d) }, String(+d.slice(8)), mark));
  }
  return g;
}
// Ficha del ciclo (desde Hoy o al tocar su línea): el día que estás viendo en Hoy (hoy u otro), con la píldora de ESE día
async function cycleSheet(month, day) {
  let c;
  const t = todayISO();
  day = day && day <= t ? day : t;
  const sh = sheet("Ciclo", h("div", { class: "sk-load" }, h("i", { class: "spin" }), "Cargando…"), null, { key: "ciclo" });
  const load = () => api("GET", "/api/ciclo?date=" + day);
  try { c = await load(); } catch (e) { sh.close(); return toast(e.message, { error: true }); }
  month = month || day.slice(0, 7);
  const reload = async () => { try { c = await load(); draw(); refresh().catch(() => {}); } catch (e) { toast(e.message, { error: true }); } };
  const draw = () => {
    if (!sh.el.isConnected) return;
    const hd = cycHead(c), st = c.stats, p = c.pildora, pill = c.metodo === "pildora", isT = day === t;
    const mLab = cap1(new Date(month + "-15T12:00").toLocaleDateString("es-ES", { month: "long", year: "numeric" }));
    const kv = (l, v, s_) => h("div", { class: "cy-kv" }, h("span", null, l), h("b", { class: "num" }, v), s_ ? h("small", { class: "faint" }, " · " + s_) : null);
    const leg = pill ? [["cy-take", "Toma"], ["cy-rest", "Descanso (sangrado)"], ["cy-bl", "Sangrado apuntado"], ["cy-pm-ok", "Tomada"]]
      : [["cy-bl", "Regla"], ["cy-pred", "Prevista"], ...(c.metodo === "ninguno" ? [["cy-fer", "Días fértiles (estimados)"]] : [])];
    const dl = isT ? "hoy" : dWk(day);
    sh.set("Ciclo", [
      !isT ? h("div", { class: "cy-day-note" }, icon("cal"), h("span", null, "Viendo el ", h("b", null, dateLabel(day, { weekday: "long", day: "numeric", month: "long" })))) : null,
      h("div", { class: "cy-top" }, h("div", { class: "grow" }, h("b", { class: "cy-big" }, hd.big), h("span", { class: "faint" }, hd.sub)),
        hd.right ? h("div", { class: "cy-r" }, h("span", { class: "faint" }, hd.right[0]), h("b", null, hd.right[1]), h("small", { class: "faint" }, hd.right[2])) : null),
      st.irregular && !pill ? h("div", { class: "note warn" }, `Tus últimos ciclos varían bastante (de ${st.min} a ${st.max} días). Es frecuente, pero si sigue así o cambia de golpe, coméntalo con tu médico.`) : null,
      pill && p && p.toca_hoy ? h("div", { class: "cy-pill" }, h("b", null, isT ? "Píldora de hoy" : `Píldora del ${dl}`), h("span", { class: "grow faint" }, p.hora ? "a las " + p.hora : ""),
        h("button", { class: "btn sm" + (p.tomada ? " primary" : ""), onclick: async () => { await cycTake(p, p.tomada, day); reload(); } }, p.tomada ? [icon("check"), " Tomada"] : "Marcar tomada")) : null,
      h("div", { class: "cy-calw" },
        h("div", { class: "cy-mh" }, h("button", { class: "icon-btn", onclick: () => { month = addDays(month + "-01", -1).slice(0, 7); draw(); } }, icon("left")),
          h("b", { class: "grow" }, mLab), h("button", { class: "icon-btn", disabled: month >= t.slice(0, 7), onclick: () => { month = addDays(month + "-28", 7).slice(0, 7); draw(); } }, icon("right"))),
        cycCalendar(c, month, (d) => cycDaySheet(c, d, reload), day),
        h("div", { class: "cy-leg" }, leg.map(([k, l]) => h("span", null, h("i", { class: k === "cy-pm-ok" ? "cy-pm ok" : "cy-d " + k }), l)))),
      h("div", { class: "row2" },
        h("button", { class: "btn", onclick: () => cycPeriodSheet(c, reload) }, pill ? "Apuntar sangrado" : "Apuntar regla"),
        h("button", { class: "btn", onclick: () => cycDaySheet(c, day, reload) }, isT ? "Apuntar hoy" : `Apuntar el ${dl}`)),
      pill ? h("div", { class: "sec-t" }, "Toma") : h("div", { class: "sec-t" }, "Tus ciclos"),
      pill ? h("div", { class: "cy-kvs" }, p ? kv("Tomadas este blíster", `${p.tomadas_blister} / ${p.de_blister}`) : null, p ? kv("Olvidos (90 días)", String(p.olvidos_90)) : null)
        : h("div", { class: "cy-kvs" }, kv("Duración media", st.media ? `${fmt(st.media)} días` : "—", st.min && st.max && st.min !== st.max ? `${st.min}–${st.max}` : null),
          kv("Regla", st.regla_media ? `${fmt(st.regla_media)} días` : "—"), kv("Ciclos apuntados", String(st.ciclos))),
      c.peso && c.peso.kg != null ? [h("div", { class: "sec-t" }, "Peso"), h("div", { class: "cy-kvs" }, kv("Antes de la regla", `${c.peso.kg > 0 ? "+" : ""}${fmt(c.peso.kg, 1)} kg`, "retención, de media"))] : null,
      h("div", { class: "note" }, "Los 5 días antes de la regla el peso de la báscula no cuenta para calibrar el gasto: sube por la retención de líquidos."),
      h("div", { class: "note" }, pill ? "Con la píldora combinada no hay ovulación: no se calculan días fértiles. El sangrado suele llegar en el descanso." : "Las predicciones son orientativas: no sirven como método anticonceptivo."),
      cycSettingsRow(c, reload),
    ].flat().filter(Boolean), null, {});
  };
  draw();
}
// Ajustes del ciclo: abajo del todo, como una fila más (antes era un engranaje junto al título)
const cycSettingsRow = (c, reload) => h("div", { class: "set-list cy-setl" }, h("button", { type: "button", class: "set-row", onclick: () => cycSettingsSheet(c, reload) },
  h("span", { class: "set-ic" }, icon("gear")), h("span", { class: "grow" }, h("b", null, "Ajustes del ciclo"), h("span", null, c.metodo === "pildora" ? "Píldora, pauta, hora y avisos" : c.metodo === "otro" ? "Anticonceptivo y avisos" : "Anticonceptivo, avisos y relaciones")), icon("right")));
// Marcar / desmarcar la píldora de un día (se guarda como su toma, igual que un suplemento; vale también en un día cerrado)
async function cycTake(p, undo, d = todayISO()) {
  if (undo) {
    const st = await api("GET", "/api/state?date=" + d), es = Object.values(st.meals).flatMap((m) => m.entries).filter((e) => e.food_id === p.id);
    return act(async () => { for (const e of es) await api("DELETE", "/api/entries/" + e.id); }, "Píldora desmarcada");
  }
  const f = await api("GET", "/api/foods/" + p.id), u = (f.units || []).find((x) => String(x.key).startsWith("p:")) || (f.units || [])[0];
  return act(() => api("POST", "/api/entries", { date: d, food_id: p.id, unit_key: u ? u.key : "x", quantity: 1, meal: "otro", time: d === todayISO() ? nowHHMM() : null }), "Píldora tomada");
}
// Ciclo desde Evolución: con el periodo (‹ mes ›, calendario y «Días») como las demás fichas; lo de ese periodo y la
// comparación de los días con regla frente al resto (como «Alcohol y descanso»)
const cycReopen = async () => { const R2 = SR || evoR(); return cycleEvoSheet(await api("GET", `/api/ciclo?desde=${R2.from}&hasta=${R2.to}`)); };
async function cycEvo() { try { await cycReopen(); } catch (e) { toast(e.message, { error: true }); } }
function cycleEvoSheet(c) {
  const R = SR || evoR(), P = c.periodo || { dias: [] }, ds = P.dias, pill = c.metodo === "pildora", t = todayISO();
  const reload = () => cycReopen().catch(() => {});
  const nB = ds.filter((x) => CY_BLEED.includes(x.flow)).length, nSp = ds.filter((x) => x.flow === "manchado").length;
  const tom = ds.filter((x) => x.pildora === "tomada").length, olv = ds.filter((x) => x.pildora === "olvido").length;
  const symC = {}; ds.forEach((x) => (x.symptoms || []).forEach((k) => { symC[k] = (symC[k] || 0) + 1; }));
  const symL = Object.entries(symC).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([k, n]) => `${((c.opciones.sintomas.find((o) => o[0] === k) || [0, k])[1]).toLowerCase()} (${n})`);
  // las reglas (o sangrados) del periodo: tramos seguidos de días con sangrado
  const runs = []; for (const x of ds) { if (!CY_BLEED.includes(x.flow)) continue; const L = runs[runs.length - 1]; if (L && daysBetween(L.b, x.fecha) <= 2) L.b = x.fecha; else runs.push({ a: x.fecha, b: x.fecha }); }
  const kpi = (l, v, s_) => h("div", { class: "kpi" }, h("div", { class: "l" }, l), h("div", { class: "v num" }, v), h("div", { class: "s" }, s_ || ""));
  const inP = R.from <= t && t <= R.to, hd = inP ? cycHead(c) : null;
  const months = []; for (let m = R.from.slice(0, 7); m <= R.to.slice(0, 7) && months.length < 2; m = addDays(m + "-28", 7).slice(0, 7)) months.push(m);
  const cmp = c.comparacion, A = cmp && cmp.sin, B = cmp && cmp.con;
  const row = (l, k, f) => { const a0 = A && A[k], b0 = B && B[k]; if (a0 == null && b0 == null) return null;
    return h("div", { class: "alc-r" }, h("span", null, l), h("b", { class: "num" }, a0 == null ? "—" : f(a0)), h("b", { class: "num" }, b0 == null ? "—" : f(b0))); };
  const lastD = [...ds].reverse().find((x) => x.flow || (x.symptoms || []).length || x.mood || x.pildora === "tomada") || ds[ds.length - 1];
  return pgSheet("Ciclo", [
    ds.length ? pgDays(pill ? "la píldora y lo apuntado cada día" : "lo apuntado cada día", () => cycDaysSheet(c, reload)) : null,
    hd ? h("div", { class: "cy-top" }, h("div", { class: "grow" }, h("b", { class: "cy-big" }, hd.big), h("span", { class: "faint" }, hd.sub)),
      hd.right ? h("div", { class: "cy-r" }, h("span", { class: "faint" }, hd.right[0]), h("b", null, hd.right[1]), h("small", { class: "faint" }, hd.right[2])) : null) : null,
    h("div", { class: "kpis k3" },
      kpi(pill ? "Días de sangrado" : "Días de regla", String(nB), nSp ? `y ${nSp} de manchado` : runs.length ? (runs.length === 1 ? "1 regla" : `${runs.length} reglas`) : R.per),
      pill ? kpi("Píldoras", `${tom}`, olv ? `${olv} sin marcar` : "ninguna olvidada") : kpi("Ciclo medio", c.stats.media ? `${fmt(c.stats.media)} d` : "—", c.stats.ciclos ? `${c.stats.ciclos} ciclos apuntados` : ""),
      kpi("Síntomas", String(Object.values(symC).reduce((a, n) => a + n, 0)), symL.length ? symL.join(", ") : "ninguno apuntado")),
    R.days <= 62 ? h("div", { class: "card panel flat cy-calw" }, months.map((m) => [months.length > 1 ? h("div", { class: "hrb-st" }, cap1(new Date(m + "-15T12:00").toLocaleDateString("es-ES", { month: "long" }))) : null,
      cycCalendar(c, m, (d) => cycDaySheet(c, d, reload))]).flat())
      : runs.length ? h("div", { class: "card panel flat" }, h("div", { class: "hrb-st", style: { marginTop: 0 } }, pill ? "Sangrados" : "Reglas"),
        h("div", { class: "cy-runs" }, runs.map((r) => h("span", null, r.a === r.b ? dShort(r.a) : `${dShort(r.a)} – ${dShort(r.b)}`)))) : null,
    cmp && A && B ? h("div", { class: "card panel flat" }, h("div", { class: "hrb-st", style: { marginTop: 0 } }, pill ? "Días con sangrado frente al resto" : "Días con regla frente al resto"),
      h("div", { class: "alc-r alc-h" }, h("span"), h("span", null, `Resto (${A.dias})`), h("span", null, `${pill ? "Sangrado" : "Regla"} (${B.dias})`)),
      row("Sueño", "dormido_min", hmDur), row("Puntos del sueño", "puntos", fmt), row("Recuperación", "recuperacion", fmt), row("Pulso dormido", "fc", (v) => fmt(v) + " lpm"),
      row("HRV", "hrv", (v) => fmt(v) + " ms"), row("Pulso en reposo", "fc_reposo", (v) => fmt(v) + " lpm"), row("Pasos", "pasos", fmt), row("Comido", "kcal", (v) => fmt(v) + " kcal"),
      row("Síntomas al día", "sintomas", (v) => fmt(v, 1)), row("Ánimo bajo", "animo_bajo_pct", (v) => fmt(v) + " %"),
      h("div", { class: "faint sm", style: { marginTop: "8px" } }, `Últimos 6 meses (desde el ${dShort(cmp.desde)}). «Resto»: días a más de 3 días de un sangrado; los de alrededor no cuentan. La noche es la que acaba esa mañana; lo comido, de los días cerrados.`))
      : h("div", { class: "note" }, `Cuando tengas apuntad${pill ? "os sangrados" : "as reglas"} (aquí o en Apple Salud), sale cómo son esos días frente al resto: sueño, recuperación, pulso, pasos, lo que comes y los síntomas.`),
    cycSettingsRow(c, reload)], cycReopen);
}
// «Días» del ciclo: cada día del periodo con la píldora, el sangrado y lo apuntado; tocando uno, su ficha
function cycDaysSheet(c, reload) {
  const ds = [...((c.periodo || {}).dias || [])].reverse(), pill = c.metodo === "pildora";
  const flowL = Object.fromEntries(CY_FLOW), moodL = Object.fromEntries(CY_MOOD), symL = Object.fromEntries(c.opciones.sintomas);
  const PL = { tomada: ["ok", "Píldora tomada"], olvido: ["miss", "Sin marcar"], toca: ["", "Toca hoy"], descanso: ["rest", "Descanso"] };
  const sh = sheet("Ciclo · días", h("div", { class: "list cy-days" }, ds.map((x) => { const pl = pill && x.pildora ? PL[x.pildora] : null;
    const sub = [pl ? pl[1] : null, x.flow && x.flow !== "nada" ? "sangrado " + flowL[x.flow].toLowerCase() : null, ...(x.symptoms || []).map((k) => (symL[k] || k).toLowerCase()), x.mood ? moodL[x.mood].toLowerCase() : null, x.note || null].filter(Boolean).join(" · ");
    return h("div", { class: "item b", onclick: () => cycDaySheet(c, x.fecha, async () => { sh.close(); reload && (await reload()); }) },
      h("span", { class: "cy-dd " + (CY_BLEED.includes(x.flow) ? "cy-bl" : x.flow === "manchado" ? "cy-sp" : "") }, String(+x.fecha.slice(8))),
      h("div", { class: "it-m" }, h("div", { class: "nm" }, cap1(dWk(x.fecha))), h("div", { class: "sub" }, sub || "Nada apuntado")),
      pl ? h("i", { class: "cy-pm " + pl[0] }) : null, h("span", { class: "chev" }, icon("right"))); })), null, { key: "cydays", sub: "Toca un día para apuntar o cambiar" });
}
// La ficha de un día: sangrado, síntomas, ánimo, relaciones y pruebas (todo opcional), y una nota
function cycDaySheet(c, d, done) {
  const x = c.dias[d] || {}, v = { flow: x.flow || null, symptoms: new Set(x.symptoms || []), mood: x.mood || null, sex: x.sex || null, test: x.test || null };
  const note = h("textarea", { class: "input", rows: 2, placeholder: "Nota" }); note.value = x.note || "";
  const one = (k, opts) => h("div", { class: "chips cy-ch" }, opts.map(([val, l]) => h("button", { type: "button", class: "chip" + (v[k] === val ? " on" : ""), onclick: (e) => { v[k] = v[k] === val ? null : val; draw(); } }, l)));
  const many = () => h("div", { class: "chips cy-ch" }, c.opciones.sintomas.map(([val, l]) => h("button", { type: "button", class: "chip" + (v.symptoms.has(val) ? " on" : ""), onclick: () => { v.symptoms.has(val) ? v.symptoms.delete(val) : v.symptoms.add(val); draw(); } }, l)));
  const box = h("div");
  // Con la píldora, arriba: si tocaba ese día, marcarla (o desmarcarla), también en días pasados
  const pd = cycPillDay(c, d);
  let tomada = pd ? pd.tomada : false;
  const pillRow = () => pd && pd.take ? h("div", { class: "cy-pill" }, h("b", null, "Píldora"), h("span", { class: "grow faint" }, tomada ? "tomada" : d < todayISO() ? "sin marcar" : ""),
    h("button", { type: "button", class: "btn sm" + (tomada ? " primary" : ""), onclick: async () => { try { await cycTake(c.pildora, tomada, d); tomada = !tomada;
      const L = c.pildora.tomadas || (c.pildora.tomadas = []); if (tomada) L.push(d); else c.pildora.tomadas = L.filter((y) => y !== d); draw(); done && done(); } catch (e) { /* ya avisado */ } } },
      tomada ? [icon("check"), " Tomada"] : "Marcar tomada")) : pd && !pd.take ? h("div", { class: "note" }, "Día de descanso de la píldora") : null;
  const draw = () => box.replaceChildren(...[
    pillRow(),
    x.salud ? h("div", { class: "note" }, "La regla de este día viene de Apple Salud; si la cambias aquí, manda lo de aquí.") : null,
    h("div", { class: "sec-t" }, "Sangrado"), one("flow", CY_FLOW),
    h("div", { class: "sec-t" }, "Síntomas"), many(),
    h("div", { class: "sec-t" }, "Ánimo"), one("mood", CY_MOOD),
    c.ajustes.relaciones === "1" ? [h("div", { class: "sec-t" }, "Relaciones"), one("sex", CY_SEX)] : null,
    h("div", { class: "sec-t" }, "Pruebas"), one("test", CY_TEST),
    h("div", { class: "sec-t" }, "Nota"), note].flat().filter(Boolean));
  draw();
  const sh = sheet(cap1(dateLabel(d, { weekday: "long", day: "numeric", month: "long" })), box,
    [h("span", { class: "grow" }), h("button", { class: "btn primary", onclick: async () => {
      try { await api("PUT", "/api/ciclo/dia/" + d, { flow: v.flow, symptoms: [...v.symptoms], mood: v.mood, sex: v.sex, test: v.test, note: note.value }); toast("Guardado"); sh.close(); done && done(); }
      catch (e) { toast(e.message, { error: true }); } } }, "Guardar")], { key: "cyday" });
}
// «Apuntar regla»: cuándo empezó y cuántos días (por defecto tu media); se pueden retocar día a día en el calendario
function cycPeriodSheet(c, done) {
  const st = h("input", { class: "input", type: "date", max: todayISO(), value: todayISO() });
  const n = h("input", { class: "input num", inputMode: "numeric", value: String(Math.round(c.stats.regla_media || 5)) });
  const sh = sheet(c.metodo === "pildora" ? "Apuntar sangrado" : "Apuntar regla", [h("div", { class: "grid2" }, field("Empezó el", st), field("Días", n)),
    h("div", { class: "note" }, "Se marcan esos días con sangrado medio (los dos últimos, ligero). Luego puedes cambiar cada día en el calendario.")],
    [h("span", { class: "grow" }), h("button", { class: "btn primary", onclick: async () => {
      try { await api("POST", "/api/ciclo/regla", { inicio: st.value, dias: parseInt(n.value) || null }); toast("Apuntada"); sh.close(); done && done(); }
      catch (e) { toast(e.message, { error: true }); } } }, "Guardar")], { center: true });
}
// Ajustes del ciclo: activarlo, el anticonceptivo, la píldora (pauta, blíster, hora) y qué avisos (los enciende «Avisos del ciclo»)
async function cycSettingsSheet(c, done) {
  c = c || await api("GET", "/api/ciclo");
  let sh = null;
  const save = async (b) => { try { c = await api("PUT", "/api/ciclo/ajustes", b); toast("Guardado"); draw(); done && done(); refresh().catch(() => {}); } catch (e) { toast(e.message, { error: true }); } };
  const sw = (on, fn) => { const i = h("input", { type: "checkbox", class: "mv-sw", checked: on }); i.addEventListener("change", () => fn(i.checked)); return i; };
  const row = (label, sub, ctl) => h("label", { class: "set-row" }, h("span", { class: "grow" }, h("b", null, label), sub ? h("span", null, sub) : null), ctl);
  const draw = () => {
    const a = c.ajustes, p = c.pildora, pill = c.metodo === "pildora";
    const pauta = h("select", { class: "set-in", style: { width: "auto" } }, [["21+7", "21 + 7 de descanso"], ["24+4", "24 + 4 de descanso"], ["28+0", "28 seguidas"]].map(([k, l]) => h("option", { value: k, selected: p && p.pauta === k }, l)));
    pauta.addEventListener("change", () => save({ pauta: pauta.value }));
    const ini = h("input", { class: "set-in", type: "date", max: todayISO(), value: p && p.estado && p.estado.inicio || (p && p.inicio) || "" });
    ini.addEventListener("change", () => ini.value && save({ inicio: ini.value }));
    const hora = h("input", { class: "set-in", type: "time", value: p && p.hora || "" });
    hora.addEventListener("change", () => save({ hora: hora.value || null }));
    const regla = h("select", { class: "set-in", style: { width: "auto" } }, [["no", "No"], ["0", "El mismo día"], ["1", "1 día antes"], ["2", "2 días antes"]].map(([k, l]) => h("option", { value: k, selected: a.aviso_regla === k }, l)));
    regla.addEventListener("change", () => save({ aviso_regla: regla.value }));
    const body = [
      h("div", { class: "set-list" }, row("Seguimiento del ciclo", "Solo lo ves tú", sw(c.activo, (v) => save({ on: v ? "1" : "0" })))),
      c.activo ? [
        h("div", { class: "sec-t" }, "Anticonceptivo"),
        h("div", { class: "seg full" }, [["ninguno", "Ninguno"], ["pildora", "Píldora"], ["otro", "Otro"]].map(([k, l]) => h("button", { class: c.metodo === k ? "on" : "", onclick: () => save({ metodo: k }) }, l))),
        h("div", { class: "note" }, c.metodo === "ninguno" ? "Se prevé la próxima regla con la media de tus ciclos y los días fértiles estimados." : pill ? "Sin días fértiles: con la píldora combinada no hay ovulación." : "DIU, implante, anillo…: solo se apunta el sangrado y los síntomas."),
        pill ? [h("div", { class: "sec-t" }, "Píldora"), h("div", { class: "set-list" }, row("Pauta", null, pauta), row("Empezó el blíster", "El primer día de este blíster", ini), row("Hora", "Para el aviso", hora))] : null,
        h("div", { class: "sec-t" }, "Avisos"),
        h("div", { class: "set-list" },
          pill ? row("Píldora cada día", "A su hora si no está marcada; en el descanso, el día que empieza y el día antes de volver", sw(a.aviso_pildora === "1", (v) => save({ aviso_pildora: v ? "1" : "0" }))) : null,
          !pill ? row("Regla prevista", null, regla) : null,
          !pill ? row("Retraso de la regla", "Si pasan 3 días de la fecha prevista sin apuntarla", sw(a.aviso_retraso === "1", (v) => save({ aviso_retraso: v ? "1" : "0" }))) : null),
        h("div", { class: "note" }, "Llegan si tienes encendido «Avisos del ciclo» en Perfil → Avisos."),
        h("div", { class: "sec-t" }, "Al apuntar un día"),
        h("div", { class: "set-list" }, row("Relaciones", "Para quien busca embarazo o por si hubo una sin protección", sw(a.relaciones === "1", (v) => save({ relaciones: v ? "1" : "0" }))))] : null,
    ].flat().filter(Boolean);
    if (sh && sh.el.isConnected) sh.set("Ajustes del ciclo", body, null, {}); else sh = sheet("Ajustes del ciclo", body, null, {});
  };
  draw();
}
// Hoy: una línea con el ciclo (o la píldora, que se marca aquí) y «Apuntar»
function cycleBlock(st, closed) {
  const c = st.ciclo; if (!c) return null;
  const p = c.pildora, isToday = st.date === st.today;
  const pseudo = { metodo: c.metodo, pildora: p, prediccion: c.prediccion }, hd = cycHead(pseudo);
  const right = c.metodo === "pildora" && p && p.toca_hoy
    ? h("button", { class: "supp-ck" + (p.tomada ? " on" : ""), title: p.tomada ? "Desmarcar" : "Marcar tomada", onclick: async (e) => { e.stopPropagation(); await cycTake(p, p.tomada, st.date); } }, p.tomada ? icon("check") : null)
    : !closed && isToday ? h("button", { class: "btn sm", onclick: async (e) => { e.stopPropagation(); const cc = await api("GET", "/api/ciclo"); cycDaySheet(cc, st.date, () => refresh().catch(() => {})); } }, c.apuntado ? "Editar" : "Apuntar") : null;
  const pillDay = c.metodo === "pildora" && p && p.toca_hoy;
  const sub = (pillDay ? [p.tomada ? "tomada" : p.hora ? "a las " + p.hora : null, hd.right ? `${hd.right[0].toLowerCase()} ${hd.right[1]}` : null]
    : [hd.right ? `${hd.right[0].toLowerCase()} ${hd.right[1]}` : hd.sub, c.apuntado && c.apuntado.flow && c.apuntado.flow !== "nada" ? "sangrado " + c.apuntado.flow : null]).filter(Boolean).join(" · ");
  return h("div", { class: "meal cyc-b" }, h("div", { class: "meal-h" }, h("h3", null, "Ciclo"), h("span", { class: "grow" }), h("button", { class: "add-btn", onclick: () => cycleSheet(null, st.date) }, "Ver", icon("right"))),
    h("div", { class: "list" }, h("div", { class: "item b cyc-it", onclick: () => cycleSheet(null, st.date) }, h("span", { class: "cyc-ic" }, "♀"),
      h("div", { class: "it-m" }, h("div", { class: "nm" }, h("span", { class: "ell" }, pillDay ? `Píldora · ${hd.big.toLowerCase()} de ${p.estado.on}` : hd.big)), h("div", { class: "sub" }, sub)), right)));
}

// ---------------------------------------------------------------- alcohol
// En gramos de alcohol puro (lo que se mide de verdad): el % vol del producto (o lo que estima el agente en lo apuntado a mano)
function alcoholLine(st) {
  const a = st.alcohol; if (!a) return null;
  return h("div", { class: "alc-l" }, h("span", { class: "alc-ic" }, "🍷"), h("div", { class: "grow" }, h("b", null, `Alcohol · ${fmt(a.g)} g`),
    h("span", { class: "faint" }, a.items.map((x) => `${x.name}${x.cantidad ? " (" + x.cantidad + ")" : ""} ${fmt(x.g)} g`).join(" · ") + ` · ≈ ${fmt(a.kcal)} kcal`)));
}
const alcReopen = async (v) => { const R2 = SR || evoR(); return alcoholSheet(await api("GET", `/api/alcohol?dias=${R2.days}&hasta=${R2.to}`)); };
function alcoholSheet(a) {
  const mx = Math.max(...a.dias.map((x) => x.g), 20);
  const bars = h("div", { class: "pbar-c alc-bars" }, a.dias.map((x) => h("i", { class: (x.g ? "" : "z") + (x.fiesta ? " party" : ""), style: { height: Math.max(x.g ? 6 : 2, 100 * x.g / mx) + "%" },
    "data-tip": `${dWk(x.fecha)}${x.fiesta ? " · 🎉" : ""}\nAlcohol | ${x.g ? fmt(x.g) + " g" : x.fiesta ? "sin apuntar" : "nada"}`, onclick: () => alcoholDaySheet(x.fecha) })));
  const cmp = (l, k, f) => { const s0 = a.sin && a.sin[k], c0 = a.con && a.con[k];
    return h("div", { class: "alc-r" }, h("span", null, l), h("b", { class: "num" }, s0 == null ? "—" : f(s0)), h("b", { class: "num" }, c0 == null ? "—" : f(c0))); };
  const mins = (m) => hmDur(m), lpm = (v) => fmt(v) + " lpm", ms = (v) => fmt(v) + " ms", pts = (v) => fmt(v);
  const lastD = [...a.dias].reverse().find((x) => x.g) || a.dias[a.dias.length - 1];
  const nf = (a.fiestas_sin_apuntar || []).length;
  return pgSheet("Alcohol y descanso", [
    pgDays("lo que bebiste cada día y cómo dormiste esa noche", () => alcoholDaySheet(lastD.fecha)),
    h("div", { class: "kpis k3" }, h("div", { class: "kpi" }, h("div", { class: "l" }, "Por semana"), h("div", { class: "v num" }, fmt(a.por_semana_g) + " g"), h("div", { class: "s" }, "de media")),
      h("div", { class: "kpi" }, h("div", { class: "l" }, "Días con alcohol"), h("div", { class: "v num" }, String(a.dias_con)), h("div", { class: "s" }, `de ${a.dias.length}`)),
      h("div", { class: "kpi" }, h("div", { class: "l" }, "Kcal del alcohol"), h("div", { class: "v num" }, fmt(a.kcal)), h("div", { class: "s" }, "7 kcal por gramo"))),
    h("div", { class: "card panel flat" }, h("div", { class: "hrb-st", style: { marginTop: 0 } }, "Cada día"), bars,
      h("div", { class: "slst-x faint" }, h("span", null, dShort(a.dias[0].fecha)), h("span", null, dShort(a.dias[a.dias.length - 1].fecha))),
      a.dias.some((x) => x.fiesta) ? h("div", { class: "p-leg slst-l" }, h("span", null, h("i", { class: "alc-pk" }), "Día de fiesta 🎉")) : null),
    nf ? h("div", { class: "note" }, `${nf} día${nf > 1 ? "s" : ""} de fiesta sin nada de alcohol apuntado: no cuentan como días con alcohol.`) : null,
    a.con && a.sin ? h("div", { class: "card panel flat" }, h("div", { class: "hrb-st", style: { marginTop: 0 } }, "Esa noche"),
      h("div", { class: "alc-r alc-h" }, h("span"), h("span", null, `Sin alcohol (${a.sin.noches})`), h("span", null, `Con alcohol (${a.con.noches})`)),
      cmp("Sueño", "dormido_min", mins), cmp("Te duermes", "acostarse", (v) => v), cmp("Pulso dormido", "fc", lpm), cmp("HRV", "hrv", ms), cmp("Recuperación", "recuperacion", pts),
      h("div", { class: "hrb-st" }, "Según cuánto"),
      h("div", { class: "alc-r alc-h" }, h("span"), h("span", null, "Noches"), h("span", null, "Sueño · recuperación")),
      a.por_cantidad.map((x) => h("div", { class: "alc-r" }, h("span", null, x.rango), h("b", { class: "num" }, String(x.noches)), h("b", { class: "num" }, x.noches ? `${hmDur(x.dormido_min)} · ${x.recuperacion != null ? fmt(x.recuperacion) : "—"}` : "—"))))
      : h("div", { class: "note" }, "Con noches del reloj con y sin alcohol, aquí sale cómo duermes y te recuperas después de beber."),
    h("div", { class: "note" }, "Un día cuenta con alcohol si tiene algo apuntado con alcohol (una bebida con su % vol o lo que estimó el agente). Lo de pasada la medianoche va al día de la fiesta. La noche de cada día es la que acaba a la mañana siguiente. Una caña (200 ml al 5 %) son unos 8 g, una copa de vino unos 12 g y un cubata unos 16–22 g."),
  ], alcReopen);
}
// Un día: lo que bebiste y cómo fue esa noche (la que acaba a la mañana siguiente)
let ALCD_SH = null;
async function alcoholDaySheet(d) {
  const open = ALCD_SH && ALCD_SH.el.isConnected;
  if (!open) ALCD_SH = sheet("Alcohol", [navBar(d, () => {}), h("div", { class: "sk-load" }, h("i", { class: "spin" }), "Cargando…")], null, { key: "alcday" });
  const b0 = ALCD_SH.el.querySelector(".sheet-b"); if (open && b0) b0.classList.add("pg-loading");
  let st, sl, rc;
  try { [st, sl, rc] = await Promise.all([api("GET", "/api/state?date=" + d), api("GET", "/api/sleep/" + addDays(d, 1)).catch(() => null), api("GET", `/api/recuperacion?dias=1&hasta=${addDays(d, 1)}`).catch(() => null)]); }
  catch (e) { if (b0) b0.classList.remove("pg-loading"); return toast(e.message, { error: true }); }
  if (b0) b0.classList.remove("pg-loading");
  if (!ALCD_SH.el.isConnected) return;
  const a = st.alcohol, n = sl && sl.noche, rp = rc && rc.dias && rc.dias[0] && rc.dias[0].puntos;
  const row = (l, v) => h("div", { class: "cy-kv" }, h("span", null, l), h("b", { class: "num" }, v));
  ALCD_SH.set("Alcohol", [navBar(d, (d2) => d2 <= todayISO() && alcoholDaySheet(d2)),
    h("div", { class: "cy-top" }, h("div", { class: "grow" }, h("b", { class: "cy-big" }, a ? fmt(a.g) + " g" : "Nada"), h("span", { class: "faint" }, a ? `de alcohol · ≈ ${fmt(a.kcal)} kcal` : st.day.party ? "Día de fiesta sin alcohol apuntado" : "sin alcohol apuntado")),
      st.day.party ? h("span", { class: "cy-r" }, h("b", null, "🎉"), h("small", { class: "faint" }, "fiesta")) : null),
    a ? h("div", { class: "cy-kvs" }, a.items.map((x) => row(x.name + (x.cantidad ? " · " + x.cantidad : ""), fmt(x.g) + " g"))) : null,
    h("div", { class: "sec-t" }, "Esa noche"),
    n ? h("div", { class: "cy-kvs" }, row("Sueño", hmDur(n.dormido_min) + ` · ${n.puntos} puntos`), row("Te dormiste", n.inicio), row("Pulso dormido", n.fc ? fmt(n.fc.media) + " lpm" : "—"),
      row("HRV", n.hrv ? fmt(n.hrv.media) + " ms" + (n.hrv_base ? ` (tu media ${fmt(n.hrv_base)})` : "") : "—"), row("Recuperación", rp != null ? String(rp) : "—"))
      : h("div", { class: "note" }, "Sin datos del reloj de esa noche.")], null, {});
}
// Recuperación de una mañana: la puntuación y de dónde sale (HRV y pulso dormido frente a tu media, y el sueño)
let RECD_SH = null;
async function recDaySheet(d) {
  const open = RECD_SH && RECD_SH.el.isConnected;
  if (!open) RECD_SH = sheet("Recuperación", [navBar(d, () => {}), h("div", { class: "sk-load" }, h("i", { class: "spin" }), "Cargando…")], null, { key: "recday" });
  const b0 = RECD_SH.el.querySelector(".sheet-b"); if (open && b0) b0.classList.add("pg-loading");
  let rc;
  try { rc = await api("GET", `/api/recuperacion?dias=1&hasta=${d}`); } catch (e) { if (b0) b0.classList.remove("pg-loading"); return toast(e.message, { error: true }); }
  if (b0) b0.classList.remove("pg-loading");
  if (!RECD_SH.el.isConnected) return;
  const x = rc.dias && rc.dias[0], row = (l, v, s_) => h("div", { class: "cy-kv" }, h("span", null, l), h("b", { class: "num" }, v), s_ ? h("small", { class: "faint" }, " · " + s_) : null);
  const lv = x && x.puntos != null ? recLevel(x.puntos) : null;
  RECD_SH.set("Recuperación", [navBar(d, (d2) => d2 <= todayISO() && recDaySheet(d2)),
    !x ? h("div", { class: "note" }, "Sin datos del reloj de esa noche.")
      : x.puntos == null ? h("div", { class: "note" }, `Hacen falta al menos 5 noches antes para tener tu media (llevas ${x.noches_base || 0}).`)
        : [h("div", { class: "rec-hero" }, h("b", { class: "num" }, x.puntos), h("div", null, h("span", { class: "slb " + lv[0] }, lv[1]), h("div", { class: "faint sm" }, dateLabel(d, { weekday: "long", day: "numeric", month: "long" })))),
          h("div", { class: "cy-kvs" },
            row("HRV", x.hrv != null ? x.hrv + " ms" : "—", x.hrv_base ? `tu media ${x.hrv_base} · ${x.partes.hrv != null ? x.partes.hrv + " puntos" : ""}` : null),
            row("Pulso dormido", x.fc + " lpm", `tu media ${x.fc_base} · ${x.partes.fc} puntos`),
            row("Sueño", String(x.sueno), "puntuación de la noche")),
          h("div", { class: "note" }, "40 % la HRV frente a tu media de 30 noches, 30 % el pulso dormido frente al suyo y 30 % la puntuación del sueño (sin HRV, mitad y mitad).")]].flat().filter(Boolean), null, {});
}
