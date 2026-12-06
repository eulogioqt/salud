// Service worker: hace que la web se pueda instalar como app y recibe los avisos (Web Push).
// No guarda nada en caché: todo viene siempre del servidor (los datos tienen que estar al día).
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));
self.addEventListener("fetch", () => {});
self.addEventListener("push", (e) => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch (_) { d = { title: "Salud", body: e.data ? e.data.text() : "" }; }
  // Botones (Android): «Tomado», «Recuérdamelo en 1 h»… Se contestan sin abrir la app.
  e.waitUntil(self.registration.showNotification(d.title || "Salud", { body: d.body || "", tag: d.tag || undefined, data: { url: d.url || "/", key: d.key || null },
    actions: Array.isArray(d.actions) ? d.actions.slice(0, 2) : [], icon: "/icons/icon-192.png", badge: "/icons/icon-192.png" }));
});
self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  const data = e.notification.data || {};
  if (e.action && data.key) {
    const done = (title, body) => self.registration.showNotification(title, { body, tag: "hecho", icon: "/icons/icon-192.png", badge: "/icons/icon-192.png", silent: true })
      .then(() => setTimeout(() => self.registration.getNotifications({ tag: "hecho" }).then((ns) => ns.forEach((n) => n.close())), 4000));
    e.waitUntil(fetch("/api/push/accion", { method: "POST", credentials: "include", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ key: data.key, accion: e.action }) })
      .then((r) => r.json().catch(() => ({})).then((j) => {
        if (!r.ok) return done("Salud", j.error || "No se pudo hacer: abre la app");
        if (e.action === "luego") return done("Vale", j.pospuesto ? "Te lo recuerdo a las " + j.pospuesto : "Te lo recuerdo más tarde");
        if (e.action === "tomado") return done("Apuntado", j.ya ? "Ya estaba apuntado" : "Marcado como tomado");
      })).catch(() => done("Salud", "Sin conexión: abre la app para apuntarlo")));
    return;
  }
  const url = data.url || "/";
  e.waitUntil(self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((cs) => {
    for (const c of cs) { if ("focus" in c) { c.navigate(url).catch(() => {}); return c.focus(); } }
    return self.clients.openWindow(url);
  }));
});
