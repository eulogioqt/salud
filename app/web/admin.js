// Panel de administración: estado de cada cuenta (móvil, reloj, avisos) y mandar avisos de prueba. Solo para ADMINS (lo comprueba el servidor).
const $ = (id) => document.getElementById(id);
const el = (t, cls, txt) => { const e = document.createElement(t); if (cls) e.className = cls; if (txt != null) e.textContent = txt; return e; };
async function api(m, p, b) {
  const r = await fetch(p, { method: m, headers: { "Content-Type": "application/json" }, body: b ? JSON.stringify(b) : undefined, credentials: "same-origin" });
  const d = await r.json().catch(() => ({})); if (!r.ok) throw new Error(d.error || r.status); return d;
}
// Botón que pide confirmación con un segundo toque (sin diálogos del navegador)
function twice(label, fn) {
  const b = el("button", "btn sm", label); let t;
  b.onclick = async () => {
    if (!b.classList.contains("conf")) { b.classList.add("conf"); b.textContent = "Confirmar"; t = setTimeout(() => { b.classList.remove("conf"); b.textContent = label; }, 4000); return; }
    clearTimeout(t); b.disabled = true; b.textContent = "…";
    try { await fn(b); } catch (e) { alert(e.message); } finally { b.disabled = false; b.classList.remove("conf"); b.textContent = label; }
  };
  return b;
}
const kv = (l, v) => { const r = el("div", "adm-kv"); r.append(el("span", null, l), el("b", null, v == null || v === "" ? "—" : String(v))); return r; };
async function load() {
  const d = await api("GET", "/api/admin/estado");
  $("srv").textContent = "Servidor " + d.servidor + (d.version ? " · " + d.version : "");
  const sel = $("to"); sel.length = 1;
  const box = $("cuentas"); box.replaceChildren();
  for (const c of d.cuentas) {
    sel.append(new Option(c.nombre, c.usuario));
    const card = el("section", "card2 adm-c");
    const h = el("div", "adm-ch"); h.append(el("h2", null, c.nombre), el("span", "faint", "@" + c.usuario));
    const m = Object.entries(c.metricas_24h || {}).map(([k, n]) => `${k} ${n}`).join(" · ");
    card.append(h, kv("Móvil", (c.plataforma === "ios" ? "iPhone" : c.plataforma === "android" ? "Android" : "—") + (c.ultimo_envio ? " · último envío " + c.ultimo_envio : "")),
      kv("Datos del reloj (24 h)", m || "nada"), kv("Copias de envíos", c.copias), kv("Avisos activados en", c.dispositivos.length ? c.dispositivos.map((x) => x.ua.replace(/\(([^)]*)\).*/, "$1")).join(" | ") : "ningún dispositivo"),
      kv("Últimos avisos", c.avisos.length ? c.avisos.map((x) => `${x.clave} (${x.ts.slice(5, 16).replace("T", " ")})`).join(" · ") : "—"),
      kv("Último día cerrado", c.ultimo_cerrado), kv("Base de datos", c.bd_kb + " KB"), kv("Última copia de seguridad", c.copia_seguridad));
    const acts = el("div", "adm-a");
    const test = el("button", "btn sm", "Aviso de prueba"); test.onclick = () => send(c.usuario, "Salud", "Aviso de prueba desde el panel");
    const env = el("button", "btn sm", "Últimos envíos del móvil"); const envBox = el("div", "adm-env");
    env.onclick = async () => { const r = await api("GET", "/api/admin/envios?usuario=" + encodeURIComponent(c.usuario));
      envBox.replaceChildren(...(r.envios.length ? r.envios.map((x) => el("div", null, `${x.cuando.slice(6, 8)}/${x.cuando.slice(4, 6)} ${x.cuando.slice(9, 11)}:${x.cuando.slice(11, 13)} · ` + Object.entries(x.tipos).map(([k, n]) => `${k} ${n}`).join(", "))) : [el("div", "faint", "Sin copias")])); };
    const ag = el("div", "adm-ag");
    const agRows = (list) => ag.replaceChildren(el("div", "adm-sub", "Conexiones"), ...(list.length ? list.map((t) => {
      const r = el("div", "adm-agr");
      r.append(el("b", null, t.kind === "pasos" ? "Móvil (pasos y reloj)" : (t.agent || "Agente").replace(/^./, (x) => x.toUpperCase()) + (t.via === "oauth" ? " · MCP" : "")),
        el("span", "faint", (t.created ? "desde " + t.created.slice(0, 10) : "") + (t.used ? " · usado " + t.used.slice(5) : " · sin usar")),
        twice("Desconectar", async () => agRows((await api("POST", "/api/admin/revocar", { usuario: c.usuario, id: t.id })).agentes)));
      return r; }) : [el("div", "faint", "Ninguna")]));
    agRows(c.agentes || []);
    const bk = twice("Copia de seguridad ahora", async (b) => { const r = await api("POST", "/api/admin/copia", { usuario: c.usuario }); out.textContent = `Copia ${r.copia} (${r.kb} KB)`; });
    const rp = twice("Reprocesar envíos del móvil", async () => { const r = await api("POST", "/api/admin/reprocesar", { usuario: c.usuario });
      out.textContent = `${r.procesados} de ${r.copias} copias procesadas${r.errores ? ` · ${r.errores} con error` : ""} (copia de seguridad hecha antes)`; });
    const out = el("div", "faint adm-res");
    acts.append(test, env, bk, rp); card.append(ag, acts, out, envBox); box.append(card);
  }
}
async function send(to, ti, tx) {
  try { const r = await api("POST", "/api/admin/push", { usuario: to, titulo: ti, texto: tx });
    $("res").textContent = Object.entries(r.enviados).map(([u, n]) => `${u}: ${n ? n + " dispositivo(s)" : "sin dispositivos con avisos"}`).join(" · ");
    load(); } catch (e) { $("res").textContent = "Error: " + e.message; }
}
$("send").onclick = () => send($("to").value, $("ti").value, $("tx").value);
load().catch((e) => { document.body.textContent = e.message; });
