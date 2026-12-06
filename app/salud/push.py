"""Avisos al móvil (Web Push): los decide y manda el servidor, con la app cerrada.

Cómo llega un aviso: el navegador del móvil (Chrome en Android; Safari en iPhone con la web en la pantalla de inicio)
da una dirección de su servicio de avisos (Google o Apple) al activar los avisos. El servidor manda ahí el aviso
cifrado y firmado (es lo que exige el estándar: RFC 8291 y RFC 8292) y el móvil lo enseña aunque la app esté cerrada.
Para firmar y cifrar se usa `cryptography` (ya está en el servidor).

Cada aviso se decide justo al mandarlo (si ya has apuntado la cena, no hay aviso de la cena), así que no hay nada
que cancelar en el móvil. Qué avisos quiere cada persona: Perfil → Avisos.
"""
from __future__ import annotations

import base64
import json
import os
import struct
import time
import urllib.request

from .db import rows, ts

# Avisos que hay, con su valor por defecto
KINDS = {
    "ciclo": ("Avisos del ciclo", "La píldora, la regla prevista y el retraso: se eligen en Ajustes → Ciclo", True),
    "suplementos": ("Suplementos", "A su hora, si no están marcados", True),
    "entreno": ("Entreno sin subir", "Cuando el reloj detecta uno que no está en Hevy", True),
    "cierre": ("Días sin cerrar", "A las {hora}, uno al día mientras quede alguno", True),
    "pesaje": ("Pesaje", "A las {hora}, si hace {dias} días que no te pesas", False),
    "pasos": ("Pasos", "A las {hora}, si te faltan menos de {faltan} para el objetivo", False),
}
# Lo que se puede cambiar de cada aviso (pulsando en él), con su valor por defecto
PARAMS = {"cierre": {"hora": "11:00"}, "pesaje": {"hora": "09:00", "dias": 3}, "pasos": {"hora": "20:30", "faltan": 3000}}


def _params(cur, k):
    out = dict(PARAMS.get(k, {}))
    for p in out:
        v = cur.get("%s_%s" % (k, p))
        if v is not None:
            out[p] = v
    return out


def _fmt_n(n):
    return format(int(n), ",").replace(",", ".")
_is_pill = lambda x: "píldora" in (x.get("name") or "").lower() or "pildora" in (x.get("name") or "").lower()


def _b64(b):
    return base64.urlsafe_b64encode(b).rstrip(b"=").decode()


def _unb64(s):
    return base64.urlsafe_b64decode(s + "=" * (-len(s) % 4))


# ------------------------------------------------------------------ claves VAPID (una por servidor) ---

def vapid(base_dir):
    """Clave del servidor para firmar los avisos; se crea la primera vez."""
    from cryptography.hazmat.primitives.asymmetric import ec
    from cryptography.hazmat.primitives import serialization
    p = os.path.join(base_dir, "vapid.json")
    if os.path.exists(p):
        with open(p) as f:
            d = json.load(f)
        key = serialization.load_pem_private_key(d["pem"].encode(), password=None)
    else:
        key = ec.generate_private_key(ec.SECP256R1())
        pem = key.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()).decode()
        with open(p, "w") as f:
            json.dump({"pem": pem}, f)
        os.chmod(p, 0o600)
    pub = key.public_key().public_bytes(serialization.Encoding.X962, serialization.PublicFormat.UncompressedPoint)
    return key, _b64(pub)


# «sub» tiene que ser un mailto: o una https:// de verdad: Apple rechaza el aviso (403 BadJwtToken) con un dominio inventado
SUB = os.environ.get("SALUD_PUSH_SUB") or "https://salud.eulogioqt.com"


def _jwt(key, aud, sub=SUB):
    from cryptography.hazmat.primitives import hashes
    from cryptography.hazmat.primitives.asymmetric import ec, utils
    h = _b64(json.dumps({"typ": "JWT", "alg": "ES256"}).encode())
    p = _b64(json.dumps({"aud": aud, "exp": int(time.time()) + 12 * 3600, "sub": sub}).encode())
    der = key.sign(("%s.%s" % (h, p)).encode(), ec.ECDSA(hashes.SHA256()))
    r, s = utils.decode_dss_signature(der)
    return "%s.%s.%s" % (h, p, _b64(r.to_bytes(32, "big") + s.to_bytes(32, "big")))


def _encrypt(sub, data: bytes):
    """Cifrado aes128gcm del aviso para esa suscripción (RFC 8291)."""
    from cryptography.hazmat.primitives.asymmetric import ec
    from cryptography.hazmat.primitives import hashes, serialization
    from cryptography.hazmat.primitives.kdf.hkdf import HKDF
    from cryptography.hazmat.primitives.ciphers.aead import AESGCM
    ua_pub = _unb64(sub["p256dh"])
    auth = _unb64(sub["auth"])
    eph = ec.generate_private_key(ec.SECP256R1())
    as_pub = eph.public_key().public_bytes(serialization.Encoding.X962, serialization.PublicFormat.UncompressedPoint)
    shared = eph.exchange(ec.ECDH(), ec.EllipticCurvePublicKey.from_encoded_point(ec.SECP256R1(), ua_pub))
    ikm = HKDF(hashes.SHA256(), 32, auth, b"WebPush: info\x00" + ua_pub + as_pub).derive(shared)
    salt = os.urandom(16)
    cek = HKDF(hashes.SHA256(), 16, salt, b"Content-Encoding: aes128gcm\x00").derive(ikm)
    nonce = HKDF(hashes.SHA256(), 12, salt, b"Content-Encoding: nonce\x00").derive(ikm)
    body = AESGCM(cek).encrypt(nonce, data + b"\x02", None)
    return salt + struct.pack(">IB", 4096, len(as_pub)) + as_pub + body


def send(base_dir, sub, title, body, url="/", tag=None, detail=False, key=None, actions=None):
    """Manda un aviso a una suscripción. Devuelve el código HTTP (404/410 = ya no existe: hay que borrarla).
    Con detail=True, (código, motivo que da el servicio de avisos) para poder ver por qué falla."""
    key, pub = vapid(base_dir)
    ep = sub["endpoint"]
    aud = "/".join(ep.split("/")[:3])
    msg = {"title": title, "body": body, "url": url, "tag": tag}
    if key:
        msg["key"] = key
    if actions:  # botones en el aviso (Android): «Tomado», «En 1 h»…
        msg["actions"] = actions
    data = json.dumps(msg, ensure_ascii=False).encode()
    req = urllib.request.Request(ep, data=_encrypt(sub, data), method="POST", headers={
        "TTL": "43200", "Content-Encoding": "aes128gcm", "Content-Type": "application/octet-stream", "Urgency": "normal",
        "Authorization": "vapid t=%s, k=%s" % (_jwt(key, aud), pub)})
    try:
        with urllib.request.urlopen(req, timeout=15) as r:
            return (r.status, "") if detail else r.status
    except urllib.error.HTTPError as e:
        why = ""
        try:
            why = e.read(300).decode("utf-8", "replace").strip()
        except Exception:
            pass
        return (e.code, why) if detail else e.code
    except OSError as e:
        return (0, str(e)[:200]) if detail else 0


# ------------------------------------------------------------------ suscripciones y ajustes (en la BD de cada persona) ---

def subscribe(conn, sub, ua=""):
    if not (sub.get("endpoint") or "").startswith("https://") or not (sub.get("keys") or {}).get("p256dh"):
        from .db import ValidationError
        raise ValidationError("Suscripción no válida")
    conn.execute("INSERT INTO push_subs(endpoint, p256dh, auth, ua, created_at) VALUES(?,?,?,?,?) ON CONFLICT(endpoint) DO UPDATE SET "
                 "p256dh=excluded.p256dh, auth=excluded.auth, ua=excluded.ua", (sub["endpoint"], sub["keys"]["p256dh"], sub["keys"]["auth"], ua[:200], ts()))
    return {"ok": True}


def unsubscribe(conn, endpoint):
    conn.execute("DELETE FROM push_subs WHERE endpoint=?", (endpoint,))
    return {"ok": True}


def prefs(conn):
    """Avisos de la persona. «Avisos del ciclo» solo sale con el ciclo activado (cuáles, en Ajustes → Ciclo)."""
    from .core import get_setting
    from . import ciclo as CY
    cur = json.loads(get_setting(conn, "avisos") or "{}")
    if "ciclo" not in cur and "pildora" in cur:  # antes era «Píldora»
        cur["ciclo"] = cur["pildora"]
    on_cycle = CY.cfg(conn)["activo"]
    out = {}
    for k, (t, w, d) in KINDS.items():
        if k == "ciclo" and not on_cycle:
            continue
        pa = _params(cur, k)
        out[k] = {"titulo": t, "cuando": w.format(**{x: (_fmt_n(v) if isinstance(v, int) and v >= 1000 else v) for x, v in pa.items()}), "on": bool(cur.get(k, d))}
        if pa:
            out[k]["ajustes"] = pa
    return out


def set_prefs(conn, data, source="web"):
    from .core import set_setting, get_setting
    cur = json.loads(get_setting(conn, "avisos") or "{}")
    import re
    cur.update({k: bool(v) for k, v in data.items() if k in KINDS})
    for k, ps in PARAMS.items():  # hora (HH:MM), días (1–14) y pasos que faltan (500–10.000)
        for p in ps:
            v = data.get("%s_%s" % (k, p))
            if v is None:
                continue
            if p == "hora":
                if not re.fullmatch(r"([01]\d|2[0-3]):[0-5]\d", str(v)):
                    from .db import ValidationError
                    raise ValidationError("Hora no válida")
                cur["%s_%s" % (k, p)] = str(v)
            else:
                lo, hi = (1, 14) if p == "dias" else (500, 10000)
                cur["%s_%s" % (k, p)] = max(lo, min(hi, int(float(v))))
    set_setting(conn, "avisos", json.dumps(cur), source)
    return prefs(conn)


# Botones de cada tipo de aviso (en Android salen debajo del aviso; en el iPhone no hay botones: se toca y se abre la app)
ACTIONS = {"supp": [{"action": "tomado", "title": "Tomado"}, {"action": "luego", "title": "Recuérdamelo en 1 h"}],
           "pasos": [{"action": "luego", "title": "Recuérdamelo en 1 h"}],
           "cierre": [{"action": "luego", "title": "Más tarde"}], "pesaje": [{"action": "luego", "title": "Mañana"}]}


def notify(base_dir, conn, title, body, url="/", tag=None, key=None, base_key=None):
    """Manda a todos los dispositivos de la persona (una sola vez por `key`). Borra las suscripciones caducadas.
    `base_key`: la clave del aviso original (si es un recordatorio pospuesto), la que llevan los botones."""
    if key and conn.execute("SELECT 1 FROM push_log WHERE key=?", (key,)).fetchone():
        return 0
    n = 0
    bk = base_key or key
    acts = ACTIONS.get((bk or "").split(":")[0])
    for s in rows(conn.execute("SELECT * FROM push_subs")):
        code = send(base_dir, s, title, body, url, tag, key=bk, actions=acts)
        if code in (404, 410):
            conn.execute("DELETE FROM push_subs WHERE endpoint=?", (s["endpoint"],))
        elif 200 <= code < 300:
            n += 1
    if key:
        conn.execute("INSERT OR IGNORE INTO push_log(key, ts) VALUES(?,?)", (key, ts()))
    return n


def test(base_dir, conn):
    """Aviso de prueba a cada dispositivo, con lo que responde su servicio de avisos (Apple, Google, Mozilla)."""
    out = []
    for s in rows(conn.execute("SELECT * FROM push_subs")):
        code, why = send(base_dir, s, "Salud", "Aviso de prueba", "/", "prueba", detail=True)
        host = s["endpoint"].split("/")[2]
        if code in (404, 410):
            conn.execute("DELETE FROM push_subs WHERE endpoint=?", (s["endpoint"],))
        out.append({"servicio": host, "codigo": code, "motivo": why, "ok": 200 <= code < 300, "ua": (s.get("ua") or "")[:120]})
    return out


# ------------------------------------------------------------------ qué avisar (cada minuto) ---

def due(conn, now):
    """Avisos que tocan ahora: [(clave única, título, texto, url)]. Se decide en el momento con los datos de ese instante."""
    from . import core, watch
    pr = prefs(conn)
    p = {k: v["on"] for k, v in pr.items()}
    aj = {k: v.get("ajustes", {}) for k, v in pr.items()}
    from . import ciclo as CY
    cy = CY.cfg(conn)
    p["ciclo"] = bool(p.get("ciclo")) and cy["activo"]
    d, hm = now.date().isoformat(), now.strftime("%H:%M")
    out = []
    taken = core.supplements_taken(conn, d)
    for x in core.supplements(conn, d):
        pill = _is_pill(x)
        on = (p["ciclo"] and cy["ciclo_metodo"] == "pildora" and cy["ciclo_aviso_pildora"] == "1") if pill else p.get("suplementos")
        if on and x.get("due") and x.get("supp_notify") and x.get("supp_time") and x["supp_time"][:5] <= hm and not taken.get(x["id"]):
            out.append(("supp:%s:%s" % (x["id"], d), x["name"], "Toca tomarla" if pill else "Toca tomarlo", "/"))
    # Ciclo: el descanso de la píldora (el día que empieza y el día antes de volver), la regla prevista y el retraso
    if p["ciclo"]:
        if cy["ciclo_metodo"] == "pildora" and cy["ciclo_aviso_pildora"] == "1":
            pl = CY.pill(conn)
            st = CY.pill_state(pl, d) if pl else None
            if st and not st.get("antes") and st["off"] and pl.get("supp_time") and pl["supp_time"][:5] <= hm:
                if st["dia"] == st["on"] + 1:
                    out.append(("ciclo:descanso:" + d, "Píldora", "Hoy empieza el descanso: %d días sin tomarla" % st["off"], "/"))
                elif st["dia"] == st["on"] + st["off"]:
                    out.append(("ciclo:vuelta:" + d, "Píldora", "Mañana empiezas el blíster nuevo", "/"))
        elif hm >= "09:00":
            pr = CY.predict(conn, d)
            if pr and cy["ciclo_aviso_regla"] in ("0", "1", "2") and pr["en_dias"] == int(cy["ciclo_aviso_regla"]) and not pr["en_regla"]:
                cuando = {0: "hoy", 1: "mañana", 2: "en 2 días"}[pr["en_dias"]]
                out.append(("ciclo:regla:" + pr["proxima"], "Regla prevista", "Te bajaría %s (entre el %s y el %s)" % (cuando, int(pr["desde"][8:]), int(pr["hasta"][8:])), "/"))
            if pr and cy["ciclo_aviso_retraso"] == "1" and pr["retraso"] == 3:
                out.append(("ciclo:retraso:" + pr["proxima"], "Ciclo", "La regla se retrasa 3 días respecto a lo previsto", "/"))
    if p.get("pasos") and hm >= aj["pasos"]["hora"]:
        st = core.get_day_row(conn, d)
        goal = int(float(core.settings(conn).get("objetivo_pasos") or 8000))
        n = (st or {}).get("steps") or 0
        if 0 < goal - n <= aj["pasos"]["faltan"]:
            out.append(("pasos:" + d, "Pasos", "Te faltan %s para los %s" % (format(goal - n, ",").replace(",", "."), format(goal, ",").replace(",", ".")), "/"))
    if p["cierre"] and hm >= aj["cierre"]["hora"]:  # una vez al día mientras queden días sin cerrar (de la última semana, con algo apuntado)
        op = [r[0] for r in conn.execute("SELECT DISTINCT d.date FROM days d JOIN entries e ON e.date=d.date AND e.deleted_at IS NULL "
                                         "WHERE d.status<>'cerrado' AND d.date<? AND d.date>=? ORDER BY d.date", (d, core.shift(d, -7)))]
        if op:
            out.append(("cierre:" + d, "Días sin cerrar" if len(op) > 1 else "Día sin cerrar",
                        "%d días sin cerrar" % len(op) if len(op) > 1 else ("Ayer está sin cerrar" if op[0] == core.shift(d, -1) else "Hay un día sin cerrar"), "/#/dia/" + op[0]))
    if p["entreno"]:
        for g in watch.pending(conn, 2):
            out.append(("entreno:%s" % g["id"], "Entreno sin subir", "%s · %s–%s · %d min" % (g["titulo"] or g["tipo"].capitalize(), g["inicio"], g["fin"], g["minutos"]), "/#/dia/" + g["fecha"]))
    if p["pesaje"] and hm >= aj["pesaje"]["hora"]:
        last = conn.execute("SELECT MAX(date) FROM days WHERE weight_kg IS NOT NULL").fetchone()[0]
        if last and last <= core.shift(d, -aj["pesaje"]["dias"]):
            out.append(("pesaje:" + d, "Pesaje", "Hace %d días que no te pesas" % ((now.date() - __import__("datetime").date.fromisoformat(last)).days), "/"))
    return out


# ------------------------------------------------------------------ posponer («Recuérdamelo en 1 h») y «Tomado» desde el aviso ---

def _snoozes(conn):
    from .core import get_setting
    try:
        return json.loads(get_setting(conn, "avisos_pospuestos") or "{}") or {}
    except ValueError:
        return {}


def _save_snoozes(conn, d):
    from .core import set_setting
    set_setting(conn, "avisos_pospuestos", json.dumps(d), "push")


def action(conn, key, what, now, minutes=60):
    """Lo que se pulsa en un aviso. «luego»: vuelve a avisar dentro de `minutes` (si para entonces sigue tocando);
    «tomado»: apunta el suplemento de ese aviso (con la hora de ahora)."""
    from . import core
    key = str(key or "")
    if not key or ":" not in key:
        raise ValueError("Aviso no válido")
    if what == "luego":
        kind = key.split(":")[0]
        if kind == "pesaje":  # «Mañana»
            minutes = max(minutes, 20 * 60)
        sn = _snoozes(conn)
        n = (sn.get(key) or {}).get("n", 0) + 1
        sn[key] = {"at": (now + __import__("datetime").timedelta(minutes=minutes)).strftime("%Y-%m-%dT%H:%M"), "n": n}
        # lo que ya caducó (de otros días) se limpia
        today_ = now.date().isoformat()
        sn = {k: v for k, v in sn.items() if v.get("at", "")[:10] >= core.shift(today_, -1)}
        _save_snoozes(conn, sn)
        return {"ok": True, "pospuesto": sn[key]["at"][11:16]}
    if what == "tomado":
        p = key.split(":")
        if p[0] != "supp" or len(p) < 3:
            raise ValueError("Este aviso no se puede marcar como tomado")
        fid, d = int(p[1]), p[2]
        if core.supplements_taken(conn, d).get(fid) is not None or any(r[0] == fid for r in conn.execute(
                "SELECT food_id FROM entries WHERE date=? AND deleted_at IS NULL AND food_id=?", (d, fid))):
            return {"ok": True, "ya": True}
        f = core.N.get_food(conn, fid)
        opts = core.N.unit_options(conn, f)
        u = next((o for o in opts if o["key"] == f.get("default_unit")), None) or next((o for o in opts if o["key"].startswith("p:")), None) or (opts[0] if opts else None)
        core.add_entry(conn, {"date": d, "food_id": fid, "unit_key": u["key"] if u else "x", "quantity": 1, "meal": "otro",
                              "time": now.strftime("%H:%M") if d == now.date().isoformat() else None}, "aviso")
        sn = _snoozes(conn)
        if sn.pop(key, None):
            _save_snoozes(conn, sn)
        return {"ok": True}
    raise ValueError("Acción no válida")


def tick(base_dir, conn, now):
    if not conn.execute("SELECT 1 FROM push_subs").fetchone():
        return 0
    n = 0
    items = due(conn, now)
    for key, title, body, url in items:
        n += notify(base_dir, conn, title, body, url, tag=key.split(":")[0], key=key)
    # Recordatorios pospuestos: si sigue tocando a esa hora (no lo has tomado, sigue sin cerrar…), se manda otra vez
    sn = _snoozes(conn)
    if sn:
        cur = {k: (t, b, u) for k, t, b, u in items}
        hm, changed = now.strftime("%Y-%m-%dT%H:%M"), False
        for k, v in list(sn.items()):
            if v.get("at", "") > hm:
                continue
            if k in cur:
                t, b, u = cur[k]
                n += notify(base_dir, conn, t, b, u, tag=k.split(":")[0], key="%s:p%d" % (k, v.get("n", 1)), base_key=k)
            sn.pop(k); changed = True
        if changed:
            _save_snoozes(conn, sn)
    return n
