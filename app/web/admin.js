// Panel de administración (solo ADMINS, lo comprueba el servidor): mandar avisos de prueba y, por cuenta, lo justo para ver
// si le llegan (dispositivos con avisos, último envío del móvil) y el mantenimiento plegado.
const $ = (id) => document.getElementById(id);
const el = (t, cls, txt) => { const e = document.createElement(t); if (cls) e.className = cls; if (txt != null) e.textContent = txt; return e; };
async function api(m, p, b) {
  const r = await fetch(p, { method: m, headers: { "Content-Type": "application/json" }, body: b ? JSON.stringify(b) : undefined, credentials: "same-origin" });
  const d = await r.json().catch(() => ({})); if (!r.ok) throw new Error(d.error || r.status); return d;
}
const ago = (s) => { if (!s) return "nunca"; const m = Math.round((Date.now() - new Date(s.replace(" ", "T"))) / 60000);
  return m < 1 ? "ahora" : m < 60 ? `hace ${m} min` : m < 1440 ? `hace ${Math.round(m / 60)} h` : `hace ${Math.round(m / 1440)} d`; };
// Botón que pide confirmación con un segundo toque (sin diálogos del navegador)
function twice(label, fn) {
  const b = el("button", "btn sm", label); let t;
  b.onclick = async () => {
    if (!b.classList.contains("conf")) { b.classList.add("conf"); b.textContent = "Confirmar"; t = setTimeout(() => { b.classList.remove("conf"); b.textContent = label; }, 4000); return; }
    clearTimeout(t); b.disabled = true; b.textContent = "…";
    try { await fn(); } catch (e) { out(b, "Error: " + e.message); } finally { b.disabled = false; b.classList.remove("conf"); b.textContent = label; }
  };
  return b;
}
const out = (b, t) => { const o = b.closest(".adm-acc").querySelector(".adm-out"); o.textContent = t; };
async function load() {
  const d = await api("GET", "/api/admin/estado");
  $("srv").textContent = "Servidor " + d.servidor + (d.version ? " · versión " + d.version : "");
  const sel = $("to"), cur = sel.value; sel.length = 1;
  const box = $("cuentas"); box.replaceChildren();
  for (const c of d.cuentas) {
    const nd = c.dispositivos.length;
    sel.append(new Option(`${c.nombre} · ${nd ? nd + (nd === 1 ? " dispositivo" : " dispositivos") : "sin avisos activados"}`, c.usuario));
    const acc = el("details", "card2 adm-acc");
    const sum = el("summary", "adm-row");
    const t = el("div", "adm-rt"); t.append(el("b", null, c.nombre), el("span", "faint", (nd ? `Avisos en ${nd} ${nd === 1 ? "dispositivo" : "dispositivos"}` : "Sin avisos activados") + ` · móvil: ${ago(c.ultimo_envio)}`));
    sum.append(t, el("span", "adm-chev", "›")); acc.append(sum);
    const kv = (l, v) => { const r = el("div", "adm-kv"); r.append(el("span", null, l), el("b", null, v == null || v === "" ? "—" : String(v))); return r; };
    acc.append(
      kv("Dispositivos con avisos", nd ? c.dispositivos.map((x) => x.ua.replace(/^Mozilla\/5\.0 \(([^)]*)\).*/, "$1")).join(" · ") : "ninguno"),
      kv("Últimos avisos", c.avisos.length ? c.avisos.slice(0, 3).map((x) => `${x.clave.split(":")[0]} ${x.ts.slice(5, 16).replace("T", " ")}`).join(" · ") : "—"),
      kv("Móvil", (c.plataforma === "ios" ? "iPhone" : c.plataforma === "android" ? "Android" : "—") + (c.ultimo_envio ? " · último envío " + ago(c.ultimo_envio) : "")),
      kv("Agentes", (c.agentes || []).filter((x) => x.kind !== "pasos").map((x) => (x.agent || "agente") + (x.used ? ` (${ago(x.used)})` : "")).join(", ") || "ninguno"));
    const mt = el("div", "adm-a");
    mt.append(
      twice("Copia de seguridad", async () => { const r = await api("POST", "/api/admin/copia", { usuario: c.usuario }); out(mt, `Copia hecha (${r.kb} KB)`); }),
      twice("Reprocesar envíos del móvil", async () => { const r = await api("POST", "/api/admin/reprocesar", { usuario: c.usuario });
        out(mt, `${r.procesados} de ${r.copias} copias procesadas${r.errores ? ` · ${r.errores} con error` : ""}`); }));
    acc.append(el("div", "adm-sub", "Mantenimiento"), mt, el("div", "faint adm-out"));
    box.append(acc);
  }
  if ([...sel.options].some((o) => o.value === cur)) sel.value = cur;
}
async function send() {
  const res = $("res");
  if (!$("tx").value.trim()) { res.className = "adm-res warn"; res.textContent = "Escribe el texto"; return; }
  try { const r = await api("POST", "/api/admin/push", { usuario: $("to").value, titulo: $("ti").value || "Salud", texto: $("tx").value });
    const ok = Object.values(r.enviados).reduce((a, n) => a + n, 0);
    res.className = "adm-res " + (ok ? "ok" : "warn");
    res.textContent = ok ? `Enviado a ${ok} ${ok === 1 ? "dispositivo" : "dispositivos"}` : "Nadie lo recibe: esa cuenta no tiene avisos activados en ningún dispositivo";
    load(); } catch (e) { res.className = "adm-res warn"; res.textContent = "Error: " + e.message; }
}
$("send").onclick = send;
load().catch((e) => { document.body.textContent = e.message; });
