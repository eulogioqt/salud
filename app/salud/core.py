"""Lógica de negocio: alimentos, diario, actividad, gasto, cierres y estadísticas.

Todas las escrituras pasan por db.tx(): atómicas, auditadas en `events` y con
incremento de la revisión que la web vigila para refrescarse.
"""
from __future__ import annotations

import csv
import io
import json
import os
import re
import sqlite3
import unicodedata
import zipfile
from datetime import date, timedelta

from . import nutrition as N
from .db import (BACKUP_DIR, DEFAULT_DB, EXPORT_DIR, ClosedDayError, NotFound, ValidationError,
                 now_local, parse_date, rev, row, rows, shift, today, ts, tx)

MEALS = ["desayuno", "almuerzo", "merienda", "cena", "otro"]
MEAL_LABEL = {"desayuno": "Desayuno", "almuerzo": "Almuerzo", "merienda": "Merienda", "cena": "Cena", "otro": "Otro"}
ACTIVITY_TYPES = ["fuerza", "calistenia", "hyrox", "carrera", "bici", "natacion", "caminata", "otro"]
INTENSITIES = ["suave", "normal", "dura", "muy dura"]

# MET brutos (Compendium of Physical Activities, valores redondeados).
# Se usa (MET - 1) para obtener gasto NETO sobre reposo: el reposo ya está en el BMR.
MET = {
    "fuerza":     {"suave": 3.0, "normal": 3.5, "dura": 5.0, "muy dura": 6.0},
    "calistenia": {"suave": 3.0, "normal": 3.8, "dura": 5.0, "muy dura": 6.0},
    "hyrox":      {"suave": 6.0, "normal": 8.0, "dura": 9.5, "muy dura": 11.0},
    "carrera":    {"suave": 8.0, "normal": 9.8, "dura": 11.5, "muy dura": 12.8},
    "bici":       {"suave": 5.0, "normal": 7.0, "dura": 9.0, "muy dura": 11.0},
    "natacion":   {"suave": 5.8, "normal": 7.0, "dura": 9.8, "muy dura": 10.5},
    "caminata":   {"suave": 3.0, "normal": 3.5, "dura": 4.5, "muy dura": 5.5},
    "otro":       {"suave": 3.0, "normal": 4.5, "dura": 6.5, "muy dura": 8.0},
}
STEP_TYPES = ("carrera", "hyrox", "caminata")  # sesiones cuyos pasos suele contar el móvil/reloj

DEFAULT_SETTINGS = {
    "sexo": ("", "H/M para Mifflin-St Jeor y los niveles de fuerza"),
    "altura_cm": ("", "cm"),
    "edad": ("", "Solo si no hay fecha de nacimiento"),
    "fecha_nacimiento": ("", "AAAA-MM-DD; la edad se calcula sola cada día"),
    "peso_estimado_kg": ("", "Solo si no hay pesajes reales recientes"),
    "neat_base_kcal": ("150", "NEAT no procedente de pasos (en casa normal 100–200)"),
    "kcal_por_kg_km": ("0.5", "Coste NETO de caminar sobre reposo"),
    "factor_zancada": ("0.415", "Zancada = altura × factor"),
    "tef_pct": ("0.10", "Efecto térmico ≈ 10 % de la ingesta registrada"),
    "objetivo_pasos": ("8000", "Pasos al día que cuentan como objetivo cumplido (rachas)"),
    # Calibración: corrige el gasto del modelo con lo que dicen la báscula y lo que se come (ver calibration())
    "cal_ajuste_kcal": ("0", "Ajuste del gasto base (metabolismo + día a día), kcal/día"),
    "cal_pasos_factor": ("1", "Multiplica las kcal de los pasos"),
    "cal_ejercicio_factor": ("1", "Multiplica las kcal de los entrenos"),
    "cal_auto": ("1", "1 = la calibración se ajusta sola cada semana con tus datos"),
    "fc_max": ("", "FC máxima (lpm) para las zonas; vacía = 220 − edad, como Zepp"),
    "neat_fuente": ("auto", "De dónde salen las kcal activas del reloj para el día a día: auto, registros (los de la app del reloj) o agregado (el total de Health Connect)"),
}
CAL_DEFAULTS = {"cal_ajuste_kcal": "0", "cal_pasos_factor": "1", "cal_ejercicio_factor": "1", "cal_auto": "1",
                "neat_base_kcal": "150", "kcal_por_kg_km": "0.5", "factor_zancada": "0.415", "tef_pct": "0.10"}
# Movimiento del día sin contar los pasos (estar de pie, tareas de casa…): se elige al cerrar el día
NEAT_LEVELS = (("cama", "En cama o enfermo", 0), ("casa", "Casi todo el día sentado", 50), ("ligero", "Algo de movimiento: recados, cocinar", 100),
               ("normal", "Normal", 150), ("activo", "Activo: mucho de pie o tareas", 250), ("muy", "Muy activo: trabajo físico", 350))


def neat_label(kcal):
    for k, l, v in NEAT_LEVELS:
        if kcal is not None and abs(kcal - v) < 1:
            return l
    return None


SUPP_WHEN = ("diario", "dias", "fiesta", "entreno", "manual")
SUPP_FIELDS = ("supp_when", "supp_days", "supp_time", "supp_notify", "supp_cycle", "supp_cycle_start", "supp_key")
_WD = ["L", "M", "X", "J", "V", "S", "D"]


def _supp_due(conn, x, d):
    """¿Toca ese día? → (sí/no, por qué). Cada día · algunos días de la semana · días de fiesta (dos tomas ese día) ·
    días de entreno · cuando lo apunte (nunca se recuerda). El ciclo (p. ej. «21+7») descansa los días de pausa."""
    when = x.get("supp_when") or "diario"
    dd = parse_date(d)
    if x.get("supp_cycle") and x.get("supp_cycle_start"):
        try:
            on, off = [int(v) for v in x["supp_cycle"].split("+")]
            k0 = (dd - parse_date(x["supp_cycle_start"])).days
            if k0 < 0:
                return False, "empieza el %s" % x["supp_cycle_start"][8:10].lstrip("0") + "/" + x["supp_cycle_start"][5:7].lstrip("0")
            k = k0 % (on + off)
            if k >= on:
                return False, "descanso del ciclo (día %d de %d)" % (k - on + 1, off)
            cyc = " · día %d de %d" % (k + 1, on)
        except (ValueError, TypeError, ZeroDivisionError):
            cyc = ""
    else:
        cyc = ""
    at = (" a las " + x["supp_time"]) if x.get("supp_time") else ""
    if when == "manual":
        return False, "cuando lo apuntes"
    if when == "dias":
        days = [int(v) for v in (x.get("supp_days") or "").split(",") if v.strip().isdigit()]
        names = "".join(_WD[i] for i in sorted(days) if 0 <= i < 7) or "—"
        return dd.weekday() in days, "los %s%s%s" % (names, at, cyc)
    if when == "fiesta":  # dos tomas ese día: antes de salir y al volver (aunque sea pasada la medianoche, cuenta para ese día)
        if (conn.execute("SELECT party FROM days WHERE date=?", (d,)).fetchone() or [0])[0]:
            return True, "antes de salir y al volver"
        return False, "los días de fiesta"
    if when == "entreno":
        trained = conn.execute("SELECT 1 FROM workouts WHERE date=? AND deleted_at IS NULL UNION SELECT 1 FROM activities WHERE date=? AND deleted_at IS NULL "
                               "AND type<>'caminata' UNION SELECT 1 FROM hc_sessions WHERE substr(start,1,10)=?", (d, d, d)).fetchone()
        return bool(trained), "los días de entreno" + at
    return True, "cada día" + at + cyc


def supplements(conn, d=None):
    """Suplementos de la persona: productos con categoría «Suplemento» y dosis sin apenas kcal (creatina, vitaminas…),
    con cuándo se toman y, si se pasa el día, si tocan ese día (`due`) y por qué (`when_txt`)."""
    out = []
    # la dosis: la medida con la que se apunta (default_unit) o, si no hay, la ración base
    for r in conn.execute("SELECT f.*, p.id AS pid, p.label, p.kcal AS pkcal FROM foods f LEFT JOIN portions p ON p.food_id=f.id AND p.deleted=0 AND "
                          "(CASE WHEN f.default_unit LIKE 'p:%' THEN p.id=CAST(substr(f.default_unit,3) AS INTEGER) ELSE p.is_default=1 END) "
                          "WHERE f.deleted=0 AND f.hidden=0 AND lower(COALESCE(f.category,'')) LIKE '%suplement%' ORDER BY f.name"):
        if r["pkcal"] is not None and r["pkcal"] < 20 and not re.search(r"prote|whey|case[ií]n|gainer|ganador", r["name"].lower()):
            # (la proteína en polvo no es suplemento aquí: se apunta en su comida con sus gramos)
            x = {"id": r["id"], "name": r["name"], "portion_id": r["pid"], "dose": r["label"], **{k: r[k] for k in SUPP_FIELDS}}
            x["supp_when"] = x["supp_when"] or "diario"
            x["doses"], x["dose_labels"] = (2, ["antes de salir", "al volver"]) if x["supp_when"] == "fiesta" else (1, None)
            if d:
                x["due"], x["when_txt"] = _supp_due(conn, x, d)
            out.append(x)
    return out


def supplements_taken(conn, d):
    ids = {x["id"] for x in supplements(conn)}
    return {r["food_id"]: r["time"] for r in conn.execute("SELECT food_id, time FROM entries WHERE date=? AND deleted_at IS NULL AND food_id IS NOT NULL", (d,))
            if r["food_id"] in ids}


def supplements_counts(conn, d):
    """{id: [horas]} de cada suplemento apuntado ese día (la B12 de fiesta se toma dos veces)."""
    ids = {x["id"] for x in supplements(conn)}
    out = {}
    for r in conn.execute("SELECT food_id, time FROM entries WHERE date=? AND deleted_at IS NULL AND food_id IS NOT NULL ORDER BY id", (d,)):  # en el orden en que se apuntaron (la de «al volver» puede ser de madrugada)
        if r["food_id"] in ids:
            out.setdefault(r["food_id"], []).append(r["time"])
    return out


def supplements_stats(conn, days=56, ref=None):
    """Constancia de cada suplemento en los últimos `days` días (desde que empezó a usarse): un estado por día
    (ok: tomado · half: le falta una toma · miss: tocaba y no · extra: tomado sin tocar · off: no tocaba · hoy: toca hoy y aún no ·
    none: antes de empezar), % de los últimos 30 días, racha actual y mejor, y la hora a la que se suele tomar."""
    end = ref or today()
    start = max(tracking_start(conn), shift(end, -(days - 1)))
    cnt, hours = {}, {}
    for r in conn.execute("SELECT food_id, date, time FROM entries WHERE deleted_at IS NULL AND food_id IS NOT NULL AND date BETWEEN ? AND ?", (start, end)):
        cnt[(r["food_id"], r["date"])] = cnt.get((r["food_id"], r["date"]), 0) + 1
        if r["time"]:
            hours.setdefault(r["food_id"], []).append(r["time"][:5])
    out = []
    for x in supplements(conn):
        first = conn.execute("SELECT min(date) FROM entries WHERE food_id=? AND deleted_at IS NULL", (x["id"],)).fetchone()[0]
        created, image = conn.execute("SELECT created_at, image FROM foods WHERE id=?", (x["id"],)).fetchone()
        created = (created or end)[:10]
        s0 = max(start, min(first or created, created))
        cells, d = [], start
        while d <= end:
            n = cnt.get((x["id"], d), 0)
            if d < s0:
                st = "none"
            else:
                due, _w = _supp_due(conn, x, d)
                need = x["doses"] if due else 1
                st = ("ok" if due else "extra") if n >= need else "half" if n else ("hoy" if d == end else "miss") if due else "off"
            cells.append({"date": d, "s": st, "n": n})
            d = shift(d, 1)
        last30 = [c for c in cells if c["date"] > shift(end, -30)]
        due30 = [c for c in last30 if c["s"] in ("ok", "miss") or (c["s"] == "half" and c["date"] != end)]  # hoy, aún a tiempo
        ok30 = sum(1 for c in due30 if c["s"] == "ok")
        streak = best = run = 0
        for c in cells:
            if c["s"] == "ok":
                run += 1
                best = max(best, run)
            elif c["s"] == "miss" or (c["s"] == "half" and c["date"] != end):
                run = 0
        streak = run
        hs = sorted(hours.get(x["id"], []))
        usual = hs[len(hs) // 2] if len(hs) >= 3 and x["doses"] == 1 else None
        out.append({"id": x["id"], "name": x["name"], "image": image, "dose": x["dose"], "supp_when": x["supp_when"], "since": s0,
                    "pct30": round(100 * ok30 / len(due30)) if due30 else None, "ok30": ok30, "due30": len(due30),
                    "streak": streak, "best": best, "usual_time": usual, "days": cells})
    return out


def set_supp_schedule(conn, food_id, data, source="web"):
    """Cuándo se toma un suplemento (lo que no venga, no se toca)."""
    fields = {}
    if "supp_when" in data:
        if data["supp_when"] not in SUPP_WHEN:
            raise ValidationError("Cuándo: %s" % ", ".join(SUPP_WHEN))
        fields["supp_when"] = data["supp_when"]
    if "supp_days" in data:
        v = data["supp_days"]
        days = sorted({int(x) for x in (v if isinstance(v, list) else str(v or "").split(",")) if str(x).strip().isdigit() and 0 <= int(x) <= 6})
        fields["supp_days"] = ",".join(map(str, days)) or None
    if "supp_time" in data:
        fields["supp_time"] = _time(data["supp_time"]) if data["supp_time"] else None
    if "supp_notify" in data:
        fields["supp_notify"] = 1 if data["supp_notify"] else 0
    if "supp_cycle" in data:
        c = (data["supp_cycle"] or "").replace(" ", "")
        if c and not re.fullmatch(r"\d{1,3}\+\d{1,3}", c):
            raise ValidationError("Ciclo: días de toma + días de descanso, p. ej. 21+7")
        fields["supp_cycle"] = c or None
    if "supp_cycle_start" in data:
        fields["supp_cycle_start"] = _date(data["supp_cycle_start"]) if data["supp_cycle_start"] else None
    if "supp_key" in data:
        fields["supp_key"] = data["supp_key"]
    if fields:
        conn.execute("UPDATE foods SET %s, updated_at=? WHERE id=?" % ", ".join("%s=?" % k for k in fields), list(fields.values()) + [ts(), food_id])
    return fields


def accept_all_review(conn, source="web"):
    """Acepta de golpe todo lo que esté «por revisar» (productos, recetas y comidas habituales)."""
    with tx(conn, "accept_all_review", source):
        n = conn.execute("UPDATE foods SET reviewed=1, updated_at=? WHERE reviewed=0", (ts(),)).rowcount
        n += conn.execute("UPDATE templates SET reviewed=1, updated_at=? WHERE reviewed=0", (ts(),)).rowcount
    return {"ok": True, "aceptados": n}


def _auto_reviewed(conn, data, source):
    """Ya no hay «por revisar»: todo se usa directamente (lo que falte por confirmar se ve por la fuente de los valores)."""
    return 1


def _norm(s):
    s = unicodedata.normalize("NFKD", s or "").encode("ascii", "ignore").decode().lower()
    return re.sub(r"\s+", " ", s).strip()


_CORP = re.compile(r"[\s,]+(ltd|limited|s\.?\s?a\.?\s?u?|s\.?\s?l\.?\s?u?|inc|gmbh|co|corp|b\.?\s?v|plc|llc|ag|spa|srl)\.?$", re.I)


def brand_short(brand):
    """«Monster Energy Ltd» → «Monster Energy» (sin la forma de la empresa)."""
    b, prev = (brand or "").strip(), None
    while b and b != prev:
        prev, b = b, _CORP.sub("", b).strip(" ,.")
    if b.isupper() and len(b) > 3:  # «MERCADONA» → «Mercadona»
        b = " ".join(w.capitalize() for w in b.split())
    return b


# Marcas propias de una cadena: si el nombre ya dice la cadena, no se repite la marca («Cogollos (Mercadona)», no «… (Hacendado)»)
_STORE_BRANDS = {"hacendado": "mercadona", "deliplus": "mercadona", "bosque verde": "mercadona", "milbona": "lidl", "chef select": "lidl"}


def display_name(name, brand):
    """Cómo se ve un producto: su nombre, tal cual («Mousse proteico»). La marca va aparte (debajo, en pequeño), no pegada
    entre paréntesis: así lo apuntado se lee como en cualquier app («Mousse proteico», no «Mousse proteico (Mercadona)»)."""
    return name


def _num(v, name, lo=None, hi=None, allow_none=True):
    if v is None or v == "":
        if allow_none:
            return None
        raise ValidationError("Falta %s" % name)
    try:
        x = float(str(v).replace(",", "."))
    except ValueError:
        raise ValidationError("%s no es un número" % name)
    if (lo is not None and x < lo) or (hi is not None and x > hi):
        raise ValidationError("%s fuera de rango (%s–%s)" % (name, lo, hi))
    return x


def _date(d):
    d = d or today()
    try:
        parse_date(d)
    except Exception:
        raise ValidationError("Fecha no válida: %s (formato AAAA-MM-DD)" % d)
    return d


def _time(t):
    if t in (None, ""):
        return None
    if not re.match(r"^([01]\d|2[0-3]):[0-5]\d$", t):
        raise ValidationError("Hora no válida: %s (HH:MM)" % t)
    return t


# ---------------------------------------------------------------- ajustes ---

def ensure_defaults(conn):
    with tx(conn, "init_settings", "sistema"):
        for k, (v, note) in DEFAULT_SETTINGS.items():
            conn.execute("INSERT OR IGNORE INTO settings(key,value,note,updated_at) VALUES(?,?,?,?)", (k, v, note, ts()))


def settings(conn):
    out = {k: v for k, (v, _n) in DEFAULT_SETTINGS.items()}
    for r in conn.execute("SELECT key,value FROM settings"):
        if r["key"] in DEFAULT_SETTINGS:
            out[r["key"]] = r["value"]
    return out


def update_settings(conn, data, source="web"):
    allowed = set(DEFAULT_SETTINGS)
    with tx(conn, "update_settings", source, payload=data):
        for k, v in data.items():
            if k not in allowed:
                raise ValidationError("Ajuste desconocido: %s" % k)
            if k == "fecha_nacimiento":
                if v and not re.match(r"^\d{4}-\d{2}-\d{2}$", str(v)):
                    raise ValidationError("Fecha de nacimiento: formato AAAA-MM-DD")
            elif k == "sexo":
                v = str(v or "").strip().upper()[:1]
                if v not in ("", "H", "M"):
                    raise ValidationError("Sexo: H (hombre) o M (mujer)")
            elif k in ("altura_cm", "edad", "peso_estimado_kg", "fc_max") and v in (None, ""):
                v = ""
            elif k == "fc_max":
                _num(v, "FC máxima", 120, 230, allow_none=False)
            elif k == "neat_fuente":
                v = str(v or "auto").strip()
                if v not in ("auto", "registros", "agregado"):
                    raise ValidationError("neat_fuente: auto, registros o agregado")
            elif k == "cal_ajuste_kcal":
                _num(v, k, -1000, 1000, allow_none=False)
            elif k in ("cal_pasos_factor", "cal_ejercicio_factor"):
                _num(v, k, 0.3, 2, allow_none=False)
            else:
                _num(v, k, 0, 10000, allow_none=False)
            conn.execute("INSERT INTO settings(key,value,updated_at) VALUES(?,?,?) "
                         "ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at",
                         (k, str(v), ts()))
    return settings(conn)


def age_on(s, d):
    """Edad en la fecha d: a partir de la fecha de nacimiento si existe; si no, el ajuste «edad»."""
    fn = s.get("fecha_nacimiento")
    if fn:
        y, m, dd = map(int, fn.split("-"))
        Y, M, D = map(int, str(d)[:10].split("-"))
        return Y - y - ((M, D) < (m, dd))
    return float(s["edad"]) if s.get("edad") not in (None, "") else None


def get_setting(conn, key, default=None):
    r = conn.execute("SELECT value FROM settings WHERE key=?", (key,)).fetchone()
    return r[0] if r and r[0] is not None else default


def set_setting(conn, key, value, source="sistema"):
    """Ajustes internos (Hevy, fechas de sincronización). No se validan como números."""
    with tx(conn, "set_setting", source, payload={"key": key, "value": "***" if "key" in key else value}):
        conn.execute("INSERT INTO settings(key,value,updated_at) VALUES(?,?,?) "
                     "ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at", (key, value, ts()))


TRACKING_START = "2026-11-09"


def tracking_start(conn):
    return get_setting(conn, "inicio_seguimiento", TRACKING_START)


def targets_list(conn):
    return rows(conn.execute("SELECT * FROM targets ORDER BY valid_from"))


def _carbs(t):
    fat_mid = ((t["fat_min_g"] or 0) + (t["fat_max_g"] or t["fat_min_g"] or 0)) / 2
    t["fat_mid_g"] = fat_mid
    t["carbs_g"] = None
    if t["kcal"] and t["protein_g"] is not None:
        t["carbs_g"] = round(max(0, (t["kcal"] - t["protein_g"] * 4 - fat_mid * 9) / 4))
    return t


def _avg_steps(conn, d, n=7):
    r = conn.execute("SELECT AVG(steps), COUNT(steps) FROM days WHERE date<? AND date>=date(?, ?) AND steps IS NOT NULL",
                     (d, d, "-%d days" % n)).fetchone()
    return (round(r[0]) if r and r[1] else None)


def _weekday_steps(conn, d, weeks=6):
    """Pasos medios del mismo día de la semana (últimas semanas): un lunes se parece más a otros lunes que a la media."""
    dd = parse_date(d)
    vals = [r[0] for r in conn.execute("SELECT steps FROM days WHERE steps IS NOT NULL AND date IN (%s)" % ",".join("?" * weeks),
                                       [(dd - timedelta(weeks=k)).isoformat() for k in range(1, weeks + 1)])]
    return round(sum(vals) / len(vals)) if len(vals) >= 2 else None


# Reparto típico de los pasos a lo largo del día (% por hora, 0–23 h): solo mientras no haya historial propio por horas
_GENERIC_HOURS = [0, 0, 0, 0, 0, 0, 1, 3, 6, 6, 5, 6, 7, 7, 6, 5, 6, 7, 7, 6, 5, 4, 2, 1]
_WD_PL = ["lunes", "martes", "miércoles", "jueves", "viernes", "sábados", "domingos"]


def _hourly_days(conn, days):
    """De esos días, los que tienen pasos por tramos cortos (no solo el total del día)."""
    if not days:
        return []
    q = ("SELECT substr(start,1,10) d FROM steps_v WHERE substr(start,1,10) IN (%s) AND (julianday(end)-julianday(start))*24 <= 3 "
         "GROUP BY 1 HAVING COUNT(*) >= 4" % ",".join("?" * len(days)))
    return [r[0] for r in conn.execute(q, days)]


def _steps_after(conn, d, t):
    """Pasos de ese día a partir de la hora t (horas con decimales); un tramo partido cuenta la parte proporcional."""
    n = 0.0
    for r in conn.execute("SELECT start, end, steps FROM steps_v WHERE substr(start,1,10)=?", (d,)):
        a = int(r["start"][11:13]) + int(r["start"][14:16]) / 60
        b = (int(r["end"][11:13]) + int(r["end"][14:16]) / 60) if r["end"] and r["end"][:10] == d else 24.0
        if b <= t:
            continue
        n += r["steps"] if a >= t or b <= a else r["steps"] * (b - t) / (b - a)
    return n


def step_projection(conn, d):
    """Pasos con los que cuenta el gasto previsto (y el objetivo) del día.
    · Días pasados y de hoy apuntados a mano: los que hay. Día pasado sin pasos: la media.
    · Hoy, con los pasos llegando del móvil: el mayor entre (A) tu media de ese día de la semana y (B) lo que llevas +
      lo que sueles andar desde la hora del último dato hasta acabar el día (media de esos mismos días de la semana; si aún
      no hay, de tus últimos días; si tampoco, el reparto típico de un día aplicado a tu media). Se suma, no se multiplica
      por tu ritmo, para que una mañana muy activa no dispare la previsión.
    Devuelve {mode: real|manual|media|ritmo, steps, now, mean, mean_label, rest, from, rest_label}."""
    day = get_day_row(conn, d)
    wd = _weekday_steps(conn, d)
    mean = wd or _avg_steps(conn, d)
    wdn = _WD_PL[parse_date(d).weekday()]
    res = {"mode": "real", "steps": day["steps"], "now": day["steps"], "mean": mean,
           "mean_label": ("tu media de los %s" % wdn) if wd else ("tu media de los últimos 7 días" if mean is not None else None)}
    steps = day["steps"]
    if d != today():
        if steps is None:
            res.update(mode="media", steps=mean)
        return res
    if steps is not None and not day["steps_auto"]:
        res["mode"] = "manual"
        return res
    if steps is None:
        res.update(mode="media", steps=mean)
        return res
    last = conn.execute("SELECT MAX(end) FROM steps_v WHERE substr(start,1,10)=? AND (julianday(end)-julianday(start))*24 <= 3", (d,)).fetchone()[0]
    if last and last[:10] == d:
        t = int(last[11:13]) + int(last[14:16]) / 60
    else:
        nl = now_local()
        t = nl.hour + nl.minute / 60
    dd = parse_date(d)
    prof = _hourly_days(conn, [(dd - timedelta(weeks=k)).isoformat() for k in range(1, 7)])
    lbl = "los %s" % wdn
    if len(prof) < 2:
        prof = _hourly_days(conn, [(dd - timedelta(days=k)).isoformat() for k in range(1, 15)])
        lbl = "tus últimos días"
        if len(prof) < 3:
            prof, lbl = [], None
    if prof:
        rest = sum(_steps_after(conn, x, t) for x in prof) / len(prof)
    elif mean is not None:
        h0 = int(t)
        rest = mean * (sum(_GENERIC_HOURS[h0 + 1:]) + _GENERIC_HOURS[h0] * (1 - (t - h0))) / sum(_GENERIC_HOURS)
        lbl = "un día normal"
    else:
        rest = None
    rest = round(rest) if rest is not None else None
    b = steps + rest if rest is not None else None
    if b is not None and (mean is None or b > mean):
        res.update(mode="ritmo", steps=b, rest=rest, rest_label=lbl, **{"from": "%02d:%02d" % (int(t), round((t - int(t)) * 60) % 60)})
    elif mean is not None and mean > steps:
        res.update(mode="media", steps=mean)
    return res


def projected_base(conn, d):
    """Gasto previsto del día entero sin la digestión (metabolismo + día a día normal + pasos previstos + entrenos).
    Devuelve (base, energía, previsión de pasos o None si cuenta con los reales)."""
    day = get_day_row(conn, d)
    acts = day_activities(conn, d)
    sp = step_projection(conn, d)
    pending = sp["mode"] in ("media", "ritmo")
    if pending:
        day = dict(day, steps=sp["steps"] if sp["steps"] is not None else (day["steps"] or 0))
    if day["neat_kcal"] is None:  # cuenta con un día «normal» hasta que se elija al cerrar
        day = dict(day, neat_kcal=float(settings(conn)["neat_base_kcal"]))
    en = energy(conn, d, 0, day, acts)
    return en["total"], en, sp


def resolve_dynamic(conn, d, t):
    """Objetivo «según tu gasto»: kcal = (metabolismo + día a día + pasos + entrenos + diferencia) / (1 − TEF),
    así lo comido menos el gasto (que incluye la digestión de lo comido) queda en la diferencia.
    Pasos: los de step_projection (hoy, el mayor entre tu media de ese día y lo que llevas + lo que sueles andar
    el resto del día; así el objetivo no baja por la mañana y sube en cuanto vas por delante de tu ritmo)."""
    base_, en, sp = projected_base(conn, d)
    no_steps = sp["mode"] in ("media", "ritmo")
    proj = sp["steps"]
    tef = float(settings(conn)["tef_pct"])
    t = dict(t)
    if en["bmr"] is None or en["total"] is None:
        t.update({"kcal": None, "protein_g": None, "fat_min_g": None, "fat_max_g": None, "dynamic_error": "Completa tu perfil (peso, altura, edad y sexo) en Ajustes"})
        return _carbs(t)
    base = en["total"]  # sin TEF: se calculó con 0 kcal ingeridas
    kcal = round((base + (t["kcal_offset"] or 0)) / (1 - tef))
    kg = en["weight_used_kg"]
    t.update({"kcal": kcal, "base_kcal": round(base), "weight_kg": kg, "projected_steps": proj if no_steps else None, "steps_pending": no_steps, "steps_plan": sp,
              "base_parts": {"bmr": en["bmr"], "neat": en["neat"], "steps": en["steps_kcal"] or 0, "steps_n": en["steps"], "steps_in_acts": en.get("steps_in_activities") or 0,
                             "exercise": en["exercise_kcal"], "exercise_list": en["exercise"],
                             "ajuste": en["calibration"]["ajuste_kcal"]},
              "tef_pct": tef,
              "protein_g": round((t["protein_per_kg"] or 2.0) * kg) if kg else None,
              "fat_min_g": round(kcal * (t["fat_min_pct"] or 25) / 100 / 9), "fat_max_g": round(kcal * (t["fat_max_pct"] or 35) / 100 / 9)})
    return _carbs(t)


def target_for(conn, d):
    t = conn.execute("SELECT * FROM targets WHERE valid_from<=? ORDER BY valid_from DESC LIMIT 1", (d,)).fetchone()
    if not t:
        t = conn.execute("SELECT * FROM targets ORDER BY valid_from LIMIT 1").fetchone()
    if not t:
        return None
    t = row(t)
    t["dynamic"] = t.get("mode") == "gasto"
    return resolve_dynamic(conn, d, t) if t["dynamic"] else _carbs(t)


def preview_target(conn, data, d=None):
    """Lo que saldría hoy con estos ajustes (sin guardar)."""
    d = _date(d)
    v = _target_values(data)
    t = {"valid_from": d, "provisional": 1, "note": None, **v}
    t["dynamic"] = v["mode"] == "gasto"
    return resolve_dynamic(conn, d, t) if t["dynamic"] else _carbs(t)


def _target_values(data):
    mode = data.get("mode") or "fijo"
    if mode not in ("fijo", "gasto"):
        raise ValidationError("Modo de objetivo no válido")
    if mode == "gasto":
        off = _num(data.get("kcal_offset"), "diferencia de kcal", -1500, 1500)
        ppk = _num(data.get("protein_per_kg"), "proteína por kg", 0.8, 3.5)
        a = _num(data.get("fat_min_pct"), "grasa mínima %", 10, 60)
        b = _num(data.get("fat_max_pct"), "grasa máxima %", 10, 60)
        if a is not None and b is not None and a > b:
            raise ValidationError("Grasa mínima mayor que máxima")
        return {"mode": "gasto", "kcal_offset": off or 0, "protein_per_kg": ppk or 2.0, "fat_min_pct": a or 25, "fat_max_pct": b or 35,
                "kcal": None, "protein_g": None, "fat_min_g": None, "fat_max_g": None}
    kcal = _num(data.get("kcal"), "kcal", 1000, 6000)
    p = _num(data.get("protein_g"), "proteína", 0, 400)
    fmin = _num(data.get("fat_min_g"), "grasa mínima", 0, 300)
    fmax = _num(data.get("fat_max_g"), "grasa máxima", 0, 300)
    if fmin is not None and fmax is not None and fmin > fmax:
        raise ValidationError("Grasa mínima mayor que máxima")
    if kcal and (p or 0) * 4 + (fmin or 0) * 9 > kcal:
        raise ValidationError("No cuadra: la proteína (%s kcal) y la grasa mínima (%s kcal) ya suman más que %s kcal"
                              % (_fmt((p or 0) * 4), _fmt((fmin or 0) * 9), _fmt(kcal)))
    return {"mode": "fijo", "kcal_offset": None, "protein_per_kg": None, "fat_min_pct": None, "fat_max_pct": None,
            "kcal": kcal, "protein_g": p, "fat_min_g": fmin, "fat_max_g": fmax}


def set_target(conn, data, source="web"):
    vf = _date(data.get("valid_from"))
    v = _target_values(data)
    with tx(conn, "set_target", source, vf, payload=data):
        conn.execute(
            "INSERT INTO targets(valid_from,kcal,protein_g,fat_min_g,fat_max_g,provisional,note,created_at,mode,kcal_offset,protein_per_kg,fat_min_pct,fat_max_pct) "
            "VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(valid_from) DO UPDATE SET kcal=excluded.kcal, "
            "protein_g=excluded.protein_g, fat_min_g=excluded.fat_min_g, fat_max_g=excluded.fat_max_g, "
            "provisional=excluded.provisional, note=excluded.note, mode=excluded.mode, kcal_offset=excluded.kcal_offset, "
            "protein_per_kg=excluded.protein_per_kg, fat_min_pct=excluded.fat_min_pct, fat_max_pct=excluded.fat_max_pct",
            (vf, v["kcal"], v["protein_g"], v["fat_min_g"], v["fat_max_g"], 1 if data.get("provisional", True) else 0, data.get("note"), ts(),
             v["mode"], v["kcal_offset"], v["protein_per_kg"], v["fat_min_pct"], v["fat_max_pct"]))
    return target_for(conn, vf)


# --------------------------------------------------------------- alimentos ---

def food_summary(conn, f, with_options=True):
    out = dict(f)
    out["display"] = display_name(f["name"], f.get("brand"))
    out["brand_label"] = brand_short(f.get("brand")) or None  # «MERCADONA» → «Mercadona», sin «S.A.»
    if with_options:
        try:
            opts = N.unit_options(conn, f)
        except ValidationError as e:
            opts, out["error"] = [], str(e)
        g = next((o for o in opts if o["key"] in ("g", "ml")), None)
        out["per100"] = N.rounded(N.scale(g["per"], 100), 1) if g else None
        for o in opts:
            o["per"] = N.rounded(o["per"], 6, 6)
        out["units"] = opts
        out["per100_unit"] = g["key"] if g else None
    if f["kind"] == "producto":
        out["portions"] = N.get_portions(conn, f["id"])
    else:
        out["items"] = N.recipe_items(conn, f["id"])
    return out


def list_foods(conn, include_hidden=False):
    q = "SELECT * FROM foods WHERE deleted=0" + ("" if include_hidden else " AND hidden=0") + " ORDER BY name COLLATE NOCASE"
    foods = [food_summary(conn, f) for f in rows(conn.execute(q))]
    since = shift(today(), -60)
    freq = {r["food_id"]: r["n"] for r in conn.execute(
        "SELECT food_id, COUNT(*) n FROM entries WHERE deleted_at IS NULL AND food_id IS NOT NULL AND date>=? GROUP BY food_id", (since,))}
    # Por comida (lo que se apunta suelto, no dentro de una receta): veces en 60 días y la cantidad de la última vez en esa comida
    by_meal = {}
    for r in conn.execute("SELECT food_id, meal, COUNT(DISTINCT date) n FROM entries WHERE deleted_at IS NULL AND food_id IS NOT NULL "
                          "AND template_id IS NULL AND date>=? GROUP BY food_id, meal", (since,)):
        by_meal.setdefault(r["food_id"], {})[r["meal"]] = r["n"]
    last, last_m = {}, {}
    for r in conn.execute(
            "SELECT food_id, meal, unit_key, quantity FROM entries WHERE deleted_at IS NULL AND food_id IS NOT NULL ORDER BY id"):
        last[r["food_id"]] = {"unit_key": r["unit_key"], "quantity": r["quantity"]}
        last_m.setdefault(r["food_id"], {})[r["meal"]] = {"unit_key": r["unit_key"], "quantity": r["quantity"]}
    for f in foods:
        f["uses_60d"] = freq.get(f["id"], 0)
        f["last"] = last.get(f["id"])
        f["uses_meal"] = by_meal.get(f["id"], {})
        f["last_meal"] = last_m.get(f["id"], {})
    return foods


def find_food(conn, ref):
    """Resuelve id numérico, código (alimento_02) o nombre aproximado."""
    if isinstance(ref, int) or (isinstance(ref, str) and ref.isdigit()):
        return N.get_food(conn, int(ref))
    r = conn.execute("SELECT * FROM foods WHERE code=?", (ref,)).fetchone()
    if r:
        return row(r)
    q = _norm(ref)
    cands = [f for f in rows(conn.execute("SELECT * FROM foods WHERE deleted=0")) if q in _norm(f["name"]) or q in _norm(f["brand"])]
    if len(cands) == 1:
        return cands[0]
    if not cands:
        raise NotFound("Ningún alimento coincide con «%s»" % ref)
    raise ValidationError("«%s» es ambiguo: %s" % (ref, "; ".join("%d %s" % (c["id"], c["name"]) for c in cands)))


def _portion_values(p):
    unit = p.get("unit") or None
    if unit not in (None, "g", "ml", "ud"):
        raise ValidationError("Unidad de ración no válida: %s" % unit)
    q = p.get("quality") or "estimacion"
    if q not in N.QUALITY_ORDER:
        raise ValidationError("Calidad no válida: %s" % q)
    q = N.norm_q(q)
    label = (p.get("label") or "").strip()
    amount = _num(p.get("amount"), "cantidad de ración", 0, 100000)
    if not label:
        if amount is None or not unit:
            raise ValidationError("Cada ración necesita un nombre o una cantidad con unidad")
        label = "%g %s" % (amount, unit)
    return (label, amount, unit,
            _num(p.get("kcal"), "kcal", 0, 10000), _num(p.get("protein_g"), "proteína", 0, 1000),
            _num(p.get("carbs_g"), "carbohidratos", 0, 1000), _num(p.get("fat_g"), "grasas", 0, 1000),
            q, p.get("source_type"), p.get("note"), 1 if p.get("is_default") else 0)


FOOD_FIELDS = ("name", "category", "brand", "status", "source", "notes", "favorite", "hidden", "image", "image_source", "reviewed", "default_unit", "old_code")


def create_food(conn, data, source="web"):
    name = (data.get("name") or "").strip()
    if not name:
        raise ValidationError("Falta el nombre")
    status = data.get("status") or N.q_from_source(data.get("source"))
    if status not in N.QUALITY_ORDER:
        raise ValidationError("Estado no válido: %s" % status)
    status = N.norm_q(status)
    portions = data.get("portions") or []
    vals = [_portion_values(p) for p in portions]
    # Sin repetidos: el mismo código de barras, o el mismo nombre y marca creado hace nada (doble toque)
    if not data.get("allow_dup"):
        m = re.search(r"open food facts\D{0,4}(\d{8,14})", data.get("source") or "", re.I)
        if m:
            r = conn.execute("SELECT name FROM foods WHERE deleted=0 AND kind='producto' AND (source LIKE ? OR image_source LIKE ?)", ("%" + m.group(1) + "%",) * 2).fetchone()
            if r:
                raise ValidationError("Ya tienes este producto: «%s»" % r[0])
        r = conn.execute("SELECT name FROM foods WHERE deleted=0 AND lower(name)=lower(?) AND COALESCE(lower(brand),'')=COALESCE(lower(?),'') AND created_at>=?",
                         (name, data.get("brand"), (now_local() - timedelta(seconds=60)).replace(microsecond=0).isoformat(sep=" "))).fetchone()
        if r:
            raise ValidationError("«%s» se acaba de crear" % r[0])
    with tx(conn, "create_food", source, payload=data):
        cur = conn.execute(
            "INSERT INTO foods(code,name,original_name,previous_name,kind,category,brand,status,source,notes,"
            "import_note,historical_text,favorite,hidden,image,image_source,reviewed,created_at,updated_at) "
            "VALUES(?,?,?,?, 'producto',?,?,?,?,?,?,?,?,0,?,?,?,?,?)",
            (data.get("code"), name, data.get("original_name"), data.get("previous_name"), data.get("category"),
             data.get("brand"), status, data.get("source"), data.get("notes"), data.get("import_note"),
             data.get("historical_text"), 1 if data.get("favorite") else 0, data.get("image"), data.get("image_source"),
             _auto_reviewed(conn, data, source), ts(), ts()))
        fid = cur.lastrowid
        set_supp_schedule(conn, fid, data, source)
        if data.get("alcohol_pct") not in (None, ""):
            conn.execute("UPDATE foods SET alcohol_pct=? WHERE id=?", (_num(data["alcohol_pct"], "alcohol (% vol)", 0, 100), fid))
        for i, v in enumerate(vals):
            pc = conn.execute(
                "INSERT INTO portions(food_id,label,amount,unit,kcal,protein_g,carbs_g,fat_g,quality,source_type,note,is_default,sort) "
                "VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)", (fid,) + v + (i,))
            if portions[i].get("by_unit"):  # lo que se toma por unidad se apunta con esta ración
                conn.execute("UPDATE foods SET default_unit=? WHERE id=?", ("p:%d" % pc.lastrowid, fid))
    return food_summary(conn, N.get_food(conn, fid))


def update_food(conn, food_id, data, source="web", apply_open_days=True):
    f = N.get_food(conn, food_id)
    sets, args = [], []
    for k in FOOD_FIELDS:
        if k in data:
            v = data[k]
            if k == "name" and not (v or "").strip():
                raise ValidationError("El nombre no puede quedar vacío")
            if k == "status" and v not in N.QUALITY_ORDER:
                raise ValidationError("Estado no válido: %s" % v)
            if k == "status":
                v = N.norm_q(v)
            if k in ("favorite", "hidden", "reviewed"):
                v = 1 if v else 0
            sets.append("%s=?" % k)
            args.append(v)
    if "alcohol_pct" in data:  # % vol de una bebida (vacío = sin alcohol)
        sets.append("alcohol_pct=?")
        args.append(None if data["alcohol_pct"] in (None, "") else _num(data["alcohol_pct"], "alcohol (% vol)", 0, 100))
    if f["kind"] == "receta":
        for k in ("recipe_servings", "recipe_cooked_weight_g"):
            if k in data:
                sets.append("%s=?" % k)
                args.append(_num(data[k], k, 0.01, 100000))
    with tx(conn, "update_food", source, ref=food_id, payload=data):
        set_supp_schedule(conn, food_id, data, source)
        if sets:
            conn.execute("UPDATE foods SET %s, updated_at=? WHERE id=?" % ", ".join(sets), args + [ts(), food_id])
        if "portions" in data and f["kind"] == "producto":
            for i, p in enumerate(data["portions"]):
                if p.get("id"):
                    if p.get("deleted"):
                        conn.execute("UPDATE portions SET deleted=1 WHERE id=? AND food_id=?", (p["id"], food_id))
                        continue
                    v = _portion_values(p)
                    conn.execute(
                        "UPDATE portions SET label=?,amount=?,unit=?,kcal=?,protein_g=?,carbs_g=?,fat_g=?,quality=?,"
                        "source_type=?,note=?,is_default=?,sort=? WHERE id=? AND food_id=?", v + (i, p["id"], food_id))
                    pid = p["id"]
                elif not p.get("deleted"):
                    pid = conn.execute(
                        "INSERT INTO portions(food_id,label,amount,unit,kcal,protein_g,carbs_g,fat_g,quality,source_type,note,is_default,sort) "
                        "VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)", (food_id,) + _portion_values(p) + (i,)).lastrowid
                else:
                    continue
                if p.get("by_unit"):
                    conn.execute("UPDATE foods SET default_unit=? WHERE id=?", ("p:%d" % pid, food_id))
        if "items" in data and f["kind"] == "receta":
            _write_recipe_items(conn, food_id, data["items"])
        refreshed = refresh_open_entries(conn, [food_id]) if apply_open_days else 0
    out = food_summary(conn, N.get_food(conn, food_id))
    out["entries_refreshed"] = refreshed
    return out


def set_food_flag(conn, food_id, flag, value, source="web"):
    if flag not in ("favorite", "hidden", "deleted"):
        raise ValidationError("Marca no válida")
    N.get_food(conn, food_id)
    with tx(conn, "food_%s" % flag, source, ref=food_id, payload={"value": value}):
        conn.execute("UPDATE foods SET %s=?, updated_at=? WHERE id=?" % flag, (1 if value else 0, ts(), food_id))
    return {"ok": True}


def food_usage(conn, food_id):
    """Dónde se usa un alimento: lo apuntado (cuántas veces y en qué días), comidas habituales y recetas."""
    n, days, d0, d1 = conn.execute("SELECT COUNT(*), COUNT(DISTINCT date), MIN(date), MAX(date) FROM entries WHERE deleted_at IS NULL AND food_id=?",
                                   (food_id,)).fetchone()
    tpls = [r[0] for r in conn.execute("SELECT DISTINCT t.name FROM template_items ti JOIN templates t ON t.id=ti.template_id "
                                       "WHERE ti.food_id=? AND t.deleted=0 ORDER BY t.name", (food_id,))]
    recs = [r[0] for r in conn.execute("SELECT DISTINCT f.name FROM recipe_items ri JOIN foods f ON f.id=ri.recipe_id "
                                       "WHERE ri.food_id=? AND f.deleted=0 ORDER BY f.name", (food_id,))]
    return {"entries": n, "days": days, "first": d0, "last": d1, "templates": tpls, "recipes": recs}


def _same_amount(conn, old_id, unit_key, qty, new_id):
    """La misma cantidad en el otro alimento: por peso (g/ml) si se puede; si no, la medida equivalente."""
    if unit_key in ("g", "ml"):
        grams, unit = qty, unit_key
    else:
        p = conn.execute("SELECT amount, unit FROM portions WHERE id=?", (int(unit_key[2:]),)).fetchone() if unit_key.startswith("p:") else None
        grams, unit = (qty * p["amount"], p["unit"]) if p and p["amount"] and p["unit"] in ("g", "ml") else (None, None)
    opts = {o["key"]: o for o in N.unit_options(conn, N.get_food(conn, new_id))}
    if grams is not None:
        for u in (unit, "g" if unit == "ml" else "ml"):  # sin densidad: 1 ml ≈ 1 g
            if u in opts:
                return u, round(grams, 2)
        for k, o in opts.items():  # una medida con peso
            if k.startswith("p:") and o.get("amount") and o.get("unit") == unit:
                return k, round(grams / o["amount"], 3)
    per = [k for k in opts if k.startswith("p:")]
    if len(per) == 1:  # «1 unidad» → «1 unidad»
        return per[0], qty
    return None


def replace_food(conn, food_id, by, source="web"):
    """Cambia un alimento por otro en todo lo apuntado (también días cerrados: es el mismo alimento), las comidas habituales y
    las recetas, y lo elimina. Lo que no se puede pasar (sin peso conocido) se queda como estaba."""
    food_id, by = int(food_id), int(by)
    if food_id == by:
        raise ValidationError("Elige otro alimento")
    N.get_food(conn, food_id); new = N.get_food(conn, by)
    moved = skipped = 0
    with tx(conn, "replace_food", source, ref=food_id, payload={"by": by}):
        for e in rows(conn.execute("SELECT * FROM entries WHERE deleted_at IS NULL AND food_id=?", (food_id,))):
            m = _same_amount(conn, food_id, e["unit_key"], e["quantity"], by)
            if not m:
                skipped += 1
                continue
            nu, qual, label, snap = N.compute(conn, by, m[0], m[1])
            conn.execute("UPDATE entries SET food_id=?,unit_key=?,quantity=?,name=?,unit_label=?,kcal=?,protein_g=?,carbs_g=?,fat_g=?,missing=?,"
                         "quality=?,snapshot=?,updated_at=? WHERE id=?",
                         (by, m[0], m[1], display_name(new["name"], new.get("brand")), label, nu["kcal"], nu["protein_g"], nu["carbs_g"], nu["fat_g"],
                          json.dumps(nu["missing"]), qual, json.dumps(snap, ensure_ascii=False), ts(), e["id"]))
            moved += 1
        for tbl, col in (("template_items", "template_id"), ("recipe_items", "recipe_id")):
            for it in rows(conn.execute("SELECT * FROM %s WHERE food_id=?" % tbl, (food_id,))):
                m = _same_amount(conn, food_id, it["unit_key"], it["quantity"], by)
                if m:
                    conn.execute("UPDATE %s SET food_id=?, unit_key=?, quantity=? WHERE id=?" % tbl, (by, m[0], m[1], it["id"]))
                else:
                    skipped += 1
        if not skipped:
            conn.execute("UPDATE foods SET deleted=1, updated_at=? WHERE id=?", (ts(), food_id))
    return {"ok": True, "moved": moved, "skipped": skipped, "deleted": not skipped}


def _write_recipe_items(conn, recipe_id, items):
    if not items:
        raise ValidationError("Una receta necesita al menos un ingrediente")
    conn.execute("DELETE FROM recipe_items WHERE recipe_id=?", (recipe_id,))
    for i, it in enumerate(items):
        fid = int(it["food_id"])
        if fid == recipe_id:
            raise ValidationError("Una receta no puede contenerse a sí misma")
        q = _num(it.get("quantity"), "cantidad", 0.0001, 100000, allow_none=False)
        conn.execute("INSERT INTO recipe_items(recipe_id,food_id,unit_key,quantity,note,sort) VALUES(?,?,?,?,?,?)",
                     (recipe_id, fid, it["unit_key"], q, it.get("note"), i))
    # Valida que todo se puede calcular (unidades correctas, sin ciclos)
    N.recipe_total(conn, N.get_food(conn, recipe_id))


def create_recipe(conn, data, source="web"):
    """Las recetas ahora son de las mismas que las comidas habituales (se apuntan sus alimentos por separado, con raciones)."""
    d = dict(data)
    if d.get("recipe_servings") and not d.get("servings"):
        d["servings"] = d["recipe_servings"]
    return create_template(conn, d, source)


def create_recipe_food(conn, data, source="web"):
    """Receta como un solo alimento (lo de antes; ya no se usa desde la web ni el agente, se mantiene para lo ya apuntado)."""
    name = (data.get("name") or "").strip()
    if not name:
        raise ValidationError("Falta el nombre")
    servings = _num(data.get("recipe_servings"), "raciones", 0.01, 1000)
    cooked = _num(data.get("recipe_cooked_weight_g"), "peso cocinado", 1, 100000)
    with tx(conn, "create_recipe", source, payload=data):
        cur = conn.execute(
            "INSERT INTO foods(name,kind,category,status,source,notes,favorite,recipe_servings,recipe_cooked_weight_g,reviewed,created_at,updated_at) "
            "VALUES(?, 'receta', ?, 'historico', 'receta propia', ?, ?, ?, ?, ?, ?, ?)",
            (name, data.get("category") or "receta", data.get("notes"), 1 if data.get("favorite", True) else 0,
             servings or 1, cooked, _auto_reviewed(conn, data, source), ts(), ts()))
        rid = cur.lastrowid
        _write_recipe_items(conn, rid, data.get("items") or [])
    return food_summary(conn, N.get_food(conn, rid))


def affected_foods(conn, food_ids):
    """El alimento y todas las recetas que lo contienen (transitivamente)."""
    out, frontier = set(food_ids), set(food_ids)
    while frontier:
        q = "SELECT DISTINCT recipe_id FROM recipe_items WHERE food_id IN (%s)" % ",".join("?" * len(frontier))
        new = {r[0] for r in conn.execute(q, list(frontier))} - out
        out |= new
        frontier = new
    return out


def refresh_open_entries(conn, food_ids):
    """Recalcula lo ya apuntado de esos alimentos (y de las recetas que los usan) en los días abiertos, y el propio producto
    también en los cerrados: corregir un producto (p. ej. ponerle la etiqueta a algo aproximado) es retroactivo.
    Debe llamarse dentro de una transacción."""
    ids = affected_foods(conn, food_ids)
    if not ids:
        return 0
    # Días cerrados: solo los productos corregidos tal cual (una receta cambiada de ingredientes no reescribe lo que ya se cerró)
    prods = [i for i in food_ids if (N.get_food(conn, i) or {}).get("kind") == "producto"]
    q = ("SELECT e.* FROM entries e LEFT JOIN days d ON d.date=e.date WHERE e.deleted_at IS NULL AND "
         "((COALESCE(d.status,'abierto')='abierto' AND e.food_id IN (%s)) OR e.food_id IN (%s))"
         % (",".join("?" * len(ids)), ",".join("?" * len(prods)) or "NULL"))
    n = 0
    for e in rows(conn.execute(q, list(ids) + prods)):
        try:
            nu, qual, label, snap = N.compute(conn, e["food_id"], e["unit_key"], e["quantity"])
        except (ValidationError, NotFound):
            continue
        food = N.get_food(conn, e["food_id"])
        conn.execute("UPDATE entries SET name=?,unit_label=?,kcal=?,protein_g=?,carbs_g=?,fat_g=?,missing=?,quality=?,"
                     "snapshot=?,updated_at=? WHERE id=?",
                     (display_name(food["name"], food.get("brand")), label, nu["kcal"], nu["protein_g"], nu["carbs_g"], nu["fat_g"],
                      json.dumps(nu["missing"]), qual, json.dumps(snap, ensure_ascii=False), ts(), e["id"]))
        n += 1
    return n


# --------------------------------------------------------------- plantillas ---

def list_templates(conn, include_hidden=False):
    q = "SELECT * FROM templates WHERE deleted=0" + ("" if include_hidden else " AND hidden=0") + " ORDER BY name COLLATE NOCASE"
    out = []
    freq = {r[0]: r[1] for r in conn.execute(  # veces que se ha apuntado en 60 días (cada día que sale cuenta una)
        "SELECT template_id, COUNT(DISTINCT date) FROM entries WHERE deleted_at IS NULL AND template_id IS NOT NULL AND date>=? GROUP BY template_id", (shift(today(), -60),))}
    bym = {}
    for r in conn.execute("SELECT template_id, meal, COUNT(DISTINCT date) FROM entries WHERE deleted_at IS NULL AND template_id IS NOT NULL "
                          "AND date>=? GROUP BY template_id, meal", (shift(today(), -60),)):
        bym.setdefault(r[0], {})[r[1]] = r[2]
    for t in rows(conn.execute(q)):
        out.append(dict(template_detail(conn, t), uses_60d=freq.get(t["id"], 0), uses_meal=bym.get(t["id"], {})))
    return out


def template_detail(conn, t):
    items, parts, quals = [], [], []
    for it in rows(conn.execute(
            "SELECT ti.*, f.name AS food_name FROM template_items ti JOIN foods f ON f.id=ti.food_id "
            "WHERE ti.template_id=? ORDER BY ti.sort, ti.id", (t["id"],))):
        try:
            n, q, label, _s = N.compute(conn, it["food_id"], it["unit_key"], it["quantity"])
            it.update({"nutr": N.rounded(n), "quality": q, "unit_label": label})
            parts.append(n)
            quals.append(q)
        except (ValidationError, NotFound) as e:
            it["error"] = str(e)
        items.append(it)
    t = dict(t)
    t["items"] = items
    t["nutr"] = N.rounded(N.total(parts)) if parts else None
    t["quality"] = N.worst(*quals) if quals else "pendiente"
    return t


def get_template(conn, tid):
    t = row(conn.execute("SELECT * FROM templates WHERE id=?", (tid,)).fetchone())
    if not t:
        raise NotFound("Receta %s no encontrada" % tid)
    return template_detail(conn, t)


def find_template(conn, ref):
    if isinstance(ref, int) or str(ref).isdigit():
        return get_template(conn, int(ref))
    q = _norm(ref)
    c = [t for t in rows(conn.execute("SELECT * FROM templates WHERE deleted=0")) if q in _norm(t["name"])]
    if len(c) == 1:
        return template_detail(conn, c[0])
    if not c:
        raise NotFound("Ninguna receta coincide con «%s»" % ref)
    raise ValidationError("«%s» es ambiguo: %s" % (ref, "; ".join(t["name"] for t in c)))


def _write_template_items(conn, tid, items):
    if not items:
        raise ValidationError("Una receta necesita al menos un alimento")
    if len(items) < 2:
        # Una receta es un conjunto (un plato, un desayuno, un batido); un producto suelto es un producto
        raise ValidationError("Una receta junta varios alimentos (un plato, un desayuno, un batido). "
                              "Un producto suelto (una barrita, una lata, un yogur) va como producto y se apunta por unidad.")
    conn.execute("DELETE FROM template_items WHERE template_id=?", (tid,))
    for i, it in enumerate(items):
        q = _num(it.get("quantity"), "cantidad", 0.0001, 100000, allow_none=False)
        N.compute(conn, int(it["food_id"]), it["unit_key"], q)  # valida
        conn.execute("INSERT INTO template_items(template_id,food_id,unit_key,quantity,sort) VALUES(?,?,?,?,?)",
                     (tid, int(it["food_id"]), it["unit_key"], q, i))


def create_template(conn, data, source="web"):
    name = (data.get("name") or "").strip()
    if not name:
        raise ValidationError("Falta el nombre")
    meal = data.get("meal")
    if meal and meal not in MEALS:
        raise ValidationError("Franja no válida")
    with tx(conn, "create_template", source, payload=data):
        serv = _num(data.get("servings"), "raciones", 0.01, 1000)
        cooked = _num(data.get("cooked_g"), "peso cocinado", 1, 100000)
        cur = conn.execute("INSERT INTO templates(name,meal,notes,favorite,servings,cooked_g,reviewed,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?)",
                           (name, meal, data.get("notes"), 1 if data.get("favorite") else 0, serv if serv and serv != 1 else None, cooked,
                            _auto_reviewed(conn, data, source), ts(), ts()))
        _write_template_items(conn, cur.lastrowid, data.get("items") or [])
    return get_template(conn, cur.lastrowid)


def update_template(conn, tid, data, source="web"):
    get_template(conn, tid)
    with tx(conn, "update_template", source, ref=tid, payload=data):
        for k in ("name", "meal", "notes", "favorite", "hidden", "deleted", "reviewed", "image", "image_source", "servings", "cooked_g"):
            if k in data:
                v = data[k]
                if k == "cooked_g":
                    v = _num(v, "peso cocinado", 1, 100000)
                if k == "servings":
                    v = _num(v, "raciones", 0.01, 1000)
                    v = v if v and v != 1 else None
                if k == "meal" and v and v not in MEALS:
                    raise ValidationError("Franja no válida")
                if k in ("favorite", "hidden", "deleted", "reviewed"):
                    v = 1 if v else 0
                conn.execute("UPDATE templates SET %s=?, updated_at=? WHERE id=?" % k, (v, ts(), tid))
        if "items" in data:
            _write_template_items(conn, tid, data["items"])
    return get_template(conn, tid)


# ------------------------------------------------------------------ diario ---

def get_day_row(conn, d):
    r = conn.execute("SELECT * FROM days WHERE date=?", (d,)).fetchone()
    if r:
        return row(r)
    return {"date": d, "status": "abierto", "weight_kg": None, "weight_time": None, "steps": None,
            "neat_kcal": None, "rest_day": None, "notes": None, "hunger": None, "energy": None, "steps_auto": 0,
            "closed_at": None, "created_at": None, "updated_at": None}


def ensure_open(conn, d):
    if get_day_row(conn, d)["status"] == "cerrado":
        raise ClosedDayError("El día %s está cerrado. Reábrelo explícitamente para modificarlo." % d)


def _ensure_day(conn, d):
    conn.execute("INSERT OR IGNORE INTO days(date,created_at,updated_at) VALUES(?,?,?)", (d, ts(), ts()))


def get_entry(conn, eid):
    e = row(conn.execute("SELECT * FROM entries WHERE id=?", (eid,)).fetchone())
    if not e:
        raise NotFound("Entrada %s no encontrada" % eid)
    return e


def _next_sort(conn, d, meal):
    r = conn.execute("SELECT COALESCE(MAX(sort),0)+1 FROM entries WHERE date=? AND meal=?", (d, meal)).fetchone()
    return r[0]


def _insert_food_entry(conn, d, meal, food_id, unit_key, quantity, time=None, note=None, template_id=None):
    nu, qual, label, snap = N.compute(conn, food_id, unit_key, quantity)
    food = N.get_food(conn, food_id)
    cur = conn.execute(
        "INSERT INTO entries(date,meal,time,sort,food_id,template_id,name,kind,unit_key,unit_label,quantity,factor,"
        "kcal,protein_g,carbs_g,fat_g,missing,quality,note,snapshot,created_at,updated_at) "
        "VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
        (d, meal, time, _next_sort(conn, d, meal), food_id, template_id, display_name(food["name"], food.get("brand")), food["kind"], unit_key, label,
         quantity, quantity, nu["kcal"], nu["protein_g"], nu["carbs_g"], nu["fat_g"], json.dumps(nu["missing"]),
         qual, note, json.dumps(snap, ensure_ascii=False), ts(), ts()))
    return cur.lastrowid


def _meal(meal):
    meal = (meal or "").lower()
    if meal not in MEALS:
        raise ValidationError("Franja no válida: %s (usa %s)" % (meal, ", ".join(MEALS)))
    return meal


def add_entry(conn, data, source="web"):
    d = _date(data.get("date"))
    meal = _meal(data.get("meal"))
    time = _time(data.get("time"))
    q = _num(data.get("quantity"), "cantidad", 0.0001, 100000, allow_none=False)
    fid = int(data["food_id"])
    with tx(conn, "add_entry", source, d, payload=data):
        if not _dose_only(conn, fid, data["unit_key"], q):
            ensure_open(conn, d)
        _ensure_day(conn, d)
        eid = _insert_food_entry(conn, d, meal, fid, data["unit_key"], q, time, data.get("note"))
        if data.get("qty_est"):
            conn.execute("UPDATE entries SET qty_est=1 WHERE id=?", (eid,))
    return entry_out(get_entry(conn, eid))


def add_estimate(conn, data, source="web"):
    """Comida fuera / no predefinida: siempre etiquetada como estimación."""
    d = _date(data.get("date"))
    meal = _meal(data.get("meal"))
    name = (data.get("name") or "").strip()
    if not name:
        raise ValidationError("Describe la comida estimada")
    kcal = _num(data.get("kcal"), "kcal", 0, 10000)
    p = _num(data.get("protein_g"), "proteína", 0, 1000)
    c = _num(data.get("carbs_g"), "carbohidratos", 0, 1000)
    f = _num(data.get("fat_g"), "grasas", 0, 1000)
    kmin = _num(data.get("kcal_min"), "kcal mínimas", 0, 10000)
    kmax = _num(data.get("kcal_max"), "kcal máximas", 0, 10000)
    if kmin is not None and kmax is not None and kmin > kmax:
        raise ValidationError("Rango de kcal invertido")
    nu = N.nutr(kcal, p, c, f)
    # «A mano»: valores exactos (etiqueta, web del fabricante) o estimados (comida fuera, sin marca); los exactos no llevan rango
    qual = "etiqueta" if data.get("exacto") or data.get("quality") == "etiqueta" else "estimacion"
    if qual == "etiqueta":
        kmin = kmax = None
    with tx(conn, "add_estimate", source, d, payload=data):
        ensure_open(conn, d)
        _ensure_day(conn, d)
        cur = conn.execute(
            "INSERT INTO entries(date,meal,time,sort,name,kind,unit_label,quantity,factor,kcal,protein_g,carbs_g,fat_g,"
            "missing,kcal_min,kcal_max,quality,note,snapshot,created_at,updated_at,alcohol_g) "
            "VALUES(?,?,?,?,?,'estimacion',?,1,1,?,?,?,?,?,?,?,?,?,?,?,?,?)",
            (d, meal, _time(data.get("time")), _next_sort(conn, d, meal), name, (data.get("unit_label") or "").strip() or "ración estimada",
             kcal, p, c, f, json.dumps(nu["missing"]), kmin, kmax, qual, data.get("note"),
             json.dumps({"tipo": "estimacion", "descripcion": name, "nota": data.get("note"), "fuente": data.get("source")}, ensure_ascii=False),
             ts(), ts(), _alc_in(data, name)))
    return entry_out(get_entry(conn, cur.lastrowid))


def _alc_in(data, name):
    """Gramos de alcohol de lo apuntado a mano: los que vienen; si no vienen, los que se deducen de la bebida."""
    if data.get("alcohol_g") not in (None, ""):
        return _num(data["alcohol_g"], "gramos de alcohol", 0, 1000)
    return guess_alcohol(name, data.get("unit_label"), data.get("note"))


def update_entry(conn, eid, data, source="web"):
    e = get_entry(conn, eid)
    if e["deleted_at"]:
        raise ValidationError("La entrada está eliminada; restáurala primero")
    with tx(conn, "update_entry", source, e["date"], ref=eid, payload=data):
        if set(data) - {"alcohol_g"}:  # los gramos de alcohol se pueden poner en un día cerrado (no cambian sus kcal ni el cierre)
            ensure_open(conn, e["date"])
        sets, args = [], []
        if "meal" in data:
            sets.append("meal=?"); args.append(_meal(data["meal"]))
        if "time" in data:
            sets.append("time=?"); args.append(_time(data["time"]))
        if "note" in data:
            sets.append("note=?"); args.append(data["note"])
        if "qty_est" in data:
            sets.append("qty_est=?"); args.append(1 if data["qty_est"] else 0)
        if e["kind"] != "estimacion" and ("quantity" in data or "unit_key" in data):
            q = _num(data.get("quantity", e["quantity"]), "cantidad", 0.0001, 100000, allow_none=False)
            uk = data.get("unit_key", e["unit_key"])
            nu, qual, label, snap = N.compute(conn, e["food_id"], uk, q)
            sets += ["unit_key=?", "unit_label=?", "quantity=?", "factor=?", "kcal=?", "protein_g=?", "carbs_g=?",
                     "fat_g=?", "missing=?", "quality=?", "snapshot=?"]
            args += [uk, label, q, q, nu["kcal"], nu["protein_g"], nu["carbs_g"], nu["fat_g"],
                     json.dumps(nu["missing"]), qual, json.dumps(snap, ensure_ascii=False)]
        if e["kind"] == "estimacion":
            vals = {k: e[k] for k in N.FIELDS}
            for k, lim in (("kcal", 10000), ("protein_g", 1000), ("carbs_g", 1000), ("fat_g", 1000),
                           ("kcal_min", 10000), ("kcal_max", 10000)):
                if k in data:
                    v = _num(data[k], k, 0, lim)
                    sets.append("%s=?" % k); args.append(v)
                    if k in vals:
                        vals[k] = v
            if "name" in data and data["name"].strip():
                sets.append("name=?"); args.append(data["name"].strip())
            if "exacto" in data or data.get("quality") in ("etiqueta", "estimacion"):
                ex = bool(data.get("exacto")) if "exacto" in data else data["quality"] == "etiqueta"
                sets.append("quality=?"); args.append("etiqueta" if ex else "estimacion")
                if ex:
                    sets += ["kcal_min=NULL", "kcal_max=NULL"]
            if "unit_label" in data:  # cantidad en palabras: «2 cubalitros», «media ración»
                sets.append("unit_label=?"); args.append((data["unit_label"] or "").strip() or "ración estimada")

            sets.append("missing=?"); args.append(json.dumps(N.nutr(**vals)["missing"]))
        if "alcohol_g" in data:  # gramos de alcohol puro (lo apuntado a mano: lo estima el agente; vacío = se deduce de la bebida)
            if data["alcohol_g"] not in (None, ""):
                ag = _num(data["alcohol_g"], "gramos de alcohol", 0, 1000)
            elif e["kind"] == "estimacion":
                ag = guess_alcohol(data.get("name") or e["name"], data.get("unit_label", e.get("unit_label")), data.get("note", e.get("note")))
            else:
                ag = None
            sets.append("alcohol_g=?"); args.append(ag)
        if sets:
            conn.execute("UPDATE entries SET %s, updated_at=? WHERE id=?" % ", ".join(sets), args + [ts(), eid])
    return entry_out(get_entry(conn, eid))


# ---- alcohol de lo apuntado a mano cuando no viene: se deduce del nombre, la cantidad y los detalles («Heineken», «pinta de sidra», «4,5 %», «250 ml»)
_ALC_DRINKS = [  # (patrón, % vol típico, ml de lo que se suele servir)
    (r"\bca[ñn]as?\b", 5.0, 200), (r"\bpintas?\b.*\bsidra|sidra.*\bpintas?\b", 4.5, 568), (r"\bsidra", 4.5, 330),
    (r"\bpintas?\b", 5.0, 568), (r"\bjarras?\b.*cerveza|cerveza.*\bjarras?\b", 5.0, 500), (r"\btercio", 5.0, 330), (r"\bquinto|botell[ií]n", 5.0, 200),
    (r"tinto de verano", 4.0, 300), (r"\bcopa.*\bvino|vino.*\bcopa|\bvino\b|\btinto\b|\bverdejo|\bribera|\brioja|\bcava\b|champ[aá]n|\bsangr[ií]a", 12.5, 150),
    (r"\bcubatas?\b|cubalitro|\bcopas?\b|\bgin[- ]?tonic|ron con|whisky|w[hi]isky|vodka|\bron\b|\bginebra|\bgin\b|tequila|jagger|j[aä]ger|licor|baileys", 37.5, 60),
    (r"chupitos?|\bshots?\b", 30.0, 30), (r"vermut|vermouth", 15.0, 100), (r"kopparberg|rekorderlig|somersby|hard seltzer|seltzer", 4.5, 330),
    (r"cervezas?|\bheineken|cruzcampo|mahou|estrella|alhambra|amstel|san miguel|victoria|corona|guinness|\bipa\b|lager", 5.0, 330),
]
_ALC_NONE = re.compile(r"sin alcohol|0[,.]0\s*%|\b0\s*%|tostada 0|zero alcohol", re.I)


def guess_alcohol(name, unit_label=None, note=None):
    """Gramos de alcohol puro de una bebida apuntada a mano, deducidos de su nombre, cantidad y detalles. None si no parece
    una bebida con alcohol. Sirve de red cuando el agente no los pone: el % vol y los ml si se dicen; si no, lo típico."""
    txt = " ".join(x for x in (name, unit_label, note) if x)
    low = _norm(txt)
    if not low or _ALC_NONE.search(txt):
        return None
    hit = next(((pct, ml) for rx, pct, ml in _ALC_DRINKS if re.search(rx, low)), None)
    m_pct = re.search(r"(\d{1,2}(?:[.,]\d)?)\s*%(?:\s*vol)?", txt)
    if not hit and not (m_pct and re.search(r"vol|alcohol|cerveza|vino|sidra|licor", low)):
        return None
    pct = float(m_pct.group(1).replace(",", ".")) if m_pct else hit[0]
    if not 0 < pct <= 80:
        return None
    ml = None
    m_ml = re.search(r"(\d+(?:[.,]\d+)?)\s*(ml|cl|l)\b", txt, re.I)
    if m_ml:
        ml = float(m_ml.group(1).replace(",", ".")) * {"ml": 1, "cl": 10, "l": 1000}[m_ml.group(2).lower()]
    else:
        ml = hit[1] if hit else 330
        lab = _norm(unit_label or "") + " " + low
        n = re.search(r"(\d+(?:[.,]\d+)?)\s*(?:x\s*)?(?:ca[ñn]as?|pintas?|cubatas?|copas?|vasos?|botell|latas?|tercios?|chupitos?|unidades|raciones|jarras?|shots?)", lab)
        k = float(n.group(1).replace(",", ".")) if n else (0.5 if re.search(r"\bmedia\b|\bmedio\b", lab) else 1)
        if re.search(r"\blata\b", lab) and not re.search(r"cerveza|lata de 33", lab) and ml == 330 and re.search(r"500|grande", lab):
            ml = 500
        if re.search(r"cubalitro", lab):
            ml, k = 100, k  # un cubalitro lleva ~100 ml de alcohol de 37,5 %
        ml *= k
    if not 0 < ml <= 5000:
        return None
    return round(ml * pct / 100 * 0.789, 1)


def entry_to_food(conn, eid, source="web"):
    """Convierte algo apuntado a mano en un producto de tu biblioteca (con sus valores, la foto y el alcohol) y deja lo
    apuntado unido a él, con la misma cantidad: así la próxima vez lo buscas y lo añades. Las kcal del día no cambian, por
    eso también vale en un día cerrado."""
    e = get_entry(conn, eid)
    if e["kind"] != "estimacion" or e["deleted_at"]:
        raise ValidationError("Solo se convierte lo apuntado a mano")
    qual = "etiqueta" if e["quality"] == "etiqueta" else "estimacion"
    lab = (e.get("unit_label") or "").strip()
    vals = {k: e[k] for k in ("kcal", "protein_g", "carbs_g", "fat_g")}
    m = re.match(r"^~?\s*(\d+(?:[.,]\d+)?)\s*(g|ml)$", lab)
    if m:  # por peso o volumen: la base por 100 y la cantidad en gramos/ml
        qty, unit = float(m.group(1).replace(",", ".")), m.group(2)
        per = {k: (None if v is None else round(v * 100 / qty, 2)) for k, v in vals.items()}
        portions = [dict(label="100 %s" % unit, amount=100, unit=unit, quality=qual, is_default=1, **per)]
        uk_kind, uk_qty = unit, qty
    else:  # por raciones o unidades («1 ración», «media lata», «2 cubalitros»): una medida con lo de una
        n = re.match(r"^(\d+(?:[.,]\d+)?)\s*(.*)$", lab)
        if lab in ("", "ración estimada"):
            k, what = 1.0, "1 ración"
        elif re.match(r"^(media|medio)\b", lab):
            k, what = 0.5, "1 " + re.sub(r"^(media|medio)\s+", "", lab)
        elif n:
            k = float(n.group(1).replace(",", "."))
            w = n.group(2).strip() or "unidad"
            sing = {"raciones": "ración", "unidades": "unidad"}.get(w, re.sub(r"(?<=[aeiouáéó])s$", "", w) if k != 1 else w)
            what = "1 " + sing
        else:
            k, what = 1.0, lab
        k = k if k > 0 else 1.0
        per = {kk: (None if v is None else round(v / k, 2)) for kk, v in vals.items()}
        portions = [dict(label=what, quality=qual, is_default=1, by_unit=True, **per)]
        uk_kind, uk_qty = None, k
    alc_pct = None
    if e.get("alcohol_g") and uk_kind == "ml":
        alc_pct = round(e["alcohol_g"] / 0.789 / uk_qty * 100, 1)
    f = create_food(conn, {"name": e["name"], "status": qual, "source": "Etiqueta" if qual == "etiqueta" else "Estimación",
                           "portions": portions, "alcohol_pct": alc_pct, "image": e.get("image"), "allow_dup": True}, source)
    fid = f["id"]
    with tx(conn, "entry_to_food", source, e["date"], ref=eid, payload={"food_id": fid}):
        uk = uk_kind or "p:%d" % conn.execute("SELECT id FROM portions WHERE food_id=? AND deleted=0 ORDER BY sort LIMIT 1", (fid,)).fetchone()[0]
        nu, q2, label, snap = N.compute(conn, fid, uk, uk_qty)
        keep_alc = e.get("alcohol_g") if alc_pct is None else None  # sin volumen no hay % vol: los gramos se quedan en lo apuntado
        conn.execute("UPDATE entries SET kind='producto', food_id=?, unit_key=?, quantity=?, factor=?, unit_label=?, kcal=?, protein_g=?, carbs_g=?, fat_g=?, "
                     "missing=?, quality=?, snapshot=?, kcal_min=NULL, kcal_max=NULL, alcohol_g=?, image=NULL, updated_at=? WHERE id=?",
                     (fid, uk, uk_qty, uk_qty, label, nu["kcal"], nu["protein_g"], nu["carbs_g"], nu["fat_g"], json.dumps(nu["missing"]), q2,
                      json.dumps(snap, ensure_ascii=False), keep_alc, ts(), eid))
    return {"food": food_summary(conn, N.get_food(conn, fid)), "entry": entry_out(get_entry(conn, eid))}


def _dose_only(conn, food_id, unit_key=None, qty=None):
    """¿Es la toma de un suplemento o de la píldora (sin apenas kcal)? Eso se puede marcar o desmarcar también en un día
    cerrado: no cambia el balance del día (p. ej. apuntar ayer la píldora que se te olvidó marcar)."""
    f = conn.execute("SELECT category, name FROM foods WHERE id=?", (food_id,)).fetchone()
    if not f or not (re.search(r"suplement", f["category"] or "", re.I) or re.search(r"p[ií]ldora", f["name"] or "", re.I)):
        return False
    try:
        nu = N.compute(conn, food_id, unit_key, qty)[0] if unit_key else None
    except Exception:
        return False
    return nu is not None and (nu.get("kcal") or 0) <= 5


def delete_entry(conn, eid, source="web"):
    e = get_entry(conn, eid)
    with tx(conn, "delete_entry", source, e["date"], ref=eid, payload={"name": e["name"]}):
        if not (e.get("food_id") and _dose_only(conn, e["food_id"], e["unit_key"], e["quantity"])):
            ensure_open(conn, e["date"])
        conn.execute("UPDATE entries SET deleted_at=? WHERE id=?", (ts(), eid))
    return {"ok": True, "id": eid}


def restore_entry(conn, eid, source="web"):
    e = get_entry(conn, eid)
    with tx(conn, "restore_entry", source, e["date"], ref=eid):
        if not (e.get("food_id") and _dose_only(conn, e["food_id"], e["unit_key"], e["quantity"])):
            ensure_open(conn, e["date"])
        conn.execute("UPDATE entries SET deleted_at=NULL, updated_at=? WHERE id=?", (ts(), eid))
    return entry_out(get_entry(conn, eid))


def apply_template(conn, tid, data, source="web"):
    """Añade los alimentos de una receta. `items` permite cambiar cantidades u omitir alimentos solo para esta vez;
    `servings` (raciones que se comen, de las que salen) escala las cantidades que no se cambian."""
    t = get_template(conn, tid)
    d = _date(data.get("date"))
    meal = _meal(data.get("meal") or t["meal"] or "otro")
    time = _time(data.get("time"))
    overrides = {int(o["id"]): o for o in (data.get("items") or []) if o.get("id")}
    eat = _num(data.get("servings"), "raciones", 0.001, 1000)
    k = (eat / (t.get("servings") or 1)) if eat else 1
    ids = []
    with tx(conn, "apply_template", source, d, ref=tid, payload=data):
        ensure_open(conn, d)
        _ensure_day(conn, d)
        for it in t["items"]:
            o = overrides.get(it["id"], {})
            if o.get("skip"):
                continue
            q = _num(o.get("quantity", it["quantity"] * k), "cantidad", 0.0001, 100000, allow_none=False)
            ids.append(_insert_food_entry(conn, d, meal, it["food_id"], o.get("unit_key", it["unit_key"]), q, time,
                                          None, tid))
        if data.get("qty_est") and ids:  # la cantidad de la receta, a ojo: lo llevan todas sus entradas
            conn.execute("UPDATE entries SET qty_est=1 WHERE id IN (%s)" % ",".join("?" * len(ids)), ids)
    return {"ok": True, "entry_ids": ids}


def entry_out(e):
    e = dict(e)
    e["missing"] = json.loads(e["missing"] or "[]")
    e["snapshot"] = json.loads(e["snapshot"]) if e.get("snapshot") else None
    return e


def day_entries(conn, d):
    return [entry_out(e) for e in rows(conn.execute(
        "SELECT * FROM entries WHERE date=? AND deleted_at IS NULL ORDER BY "
        "CASE meal WHEN 'desayuno' THEN 1 WHEN 'almuerzo' THEN 2 WHEN 'merienda' THEN 3 WHEN 'cena' THEN 4 ELSE 5 END, "
        "COALESCE(time,'99'), sort, id", (d,)))]


def entry_alcohol(conn, e, ids=None):
    """Gramos de alcohol de una entrada: los que puso el agente (comida a mano) o los de su producto o receta."""
    if e.get("alcohol_g") is not None:
        return e["alcohol_g"]
    ids = N.alcohol_ids(conn) if ids is None else ids
    if e.get("food_id") in ids and e.get("unit_key"):
        try:
            return N.alcohol_of(conn, e["food_id"], e["unit_key"], e["quantity"])
        except Exception:
            return None
    return 0.0


def day_alcohol(conn, d, entries=None):
    """Alcohol del día: total en gramos y cada bebida (None si no hay)."""
    ids = N.alcohol_ids(conn)
    items = []
    for e in entries if entries is not None else day_entries(conn, d):
        g = entry_alcohol(conn, e, ids)
        if g:
            items.append({"id": e["id"], "name": e["name"], "cantidad": e.get("unit_label"), "g": round(g, 1)})
    if not items:
        return None
    return {"g": round(sum(x["g"] for x in items), 1), "items": items, "kcal": round(sum(x["g"] for x in items) * 7)}


def alcohol_by_day(conn, a, b):
    """{fecha: gramos} de los días con alcohol entre a y b."""
    ids = N.alcohol_ids(conn)
    q = "SELECT * FROM entries WHERE date>=? AND date<=? AND deleted_at IS NULL AND (alcohol_g > 0"
    if ids:
        q += " OR food_id IN (%s)" % ",".join(map(str, ids))
    out = {}
    for e in rows(conn.execute(q + ")", (a, b))):
        g = entry_alcohol(conn, e, ids)
        if g:
            out[e["date"]] = out.get(e["date"], 0) + g
    return {d: round(v, 1) for d, v in out.items()}


def update_day(conn, d, data, source="web"):
    d = _date(d)
    fields = {}
    if "weight_kg" in data:
        fields["weight_kg"] = _num(data["weight_kg"], "peso", 30, 250)
        fields["weight_time"] = _time(data.get("weight_time")) if data.get("weight_time") else (
            now_local().strftime("%H:%M") if fields["weight_kg"] is not None and d == today() else None)
    if "steps" in data:
        s = _num(data["steps"], "pasos", 0, 150000)
        fields["steps"] = None if s is None else int(s)
        fields["steps_auto"] = 0
    if "neat_kcal" in data:
        fields["neat_kcal"] = _num(data["neat_kcal"], "NEAT", 0, 2000)
    if "rest_day" in data:
        fields["rest_day"] = None if data["rest_day"] is None else (1 if data["rest_day"] else 0)
    for k in ("notes",):
        if k in data:
            fields[k] = data[k]
    for k in ("hunger", "energy"):
        if k in data:
            v = _num(data[k], k, 1, 5)
            fields[k] = None if v is None else int(v)
    party_only = False
    if "fiesta" in data or "party" in data:
        fields["party"] = 1 if data.get("fiesta", data.get("party")) else 0
        party_only = len(fields) == 1
    if not fields:
        raise ValidationError("Nada que actualizar")
    with tx(conn, "update_day", source, d, payload=data):
        if not party_only:  # marcar un día de fiesta se puede también con el día cerrado (no cambia lo apuntado)
            ensure_open(conn, d)
        _ensure_day(conn, d)
        conn.execute("UPDATE days SET %s, updated_at=? WHERE date=?" % ", ".join("%s=?" % k for k in fields),
                     list(fields.values()) + [ts(), d])
    return get_day_row(conn, d)


# --------------------------------------------------------------- actividad ---

def _activity_values(data):
    t = (data.get("type") or "").lower()
    if t not in ACTIVITY_TYPES:
        raise ValidationError("Tipo de actividad no válido: %s (usa %s)" % (t, ", ".join(ACTIVITY_TYPES)))
    inten = (data.get("intensity") or "normal").lower()
    if inten not in INTENSITIES:
        raise ValidationError("Intensidad no válida: %s" % inten)
    minutes = _num(data.get("minutes"), "minutos", 1, 600)
    kcal = _num(data.get("kcal_net"), "kcal netas", 0, 3000)
    src = data.get("kcal_source") or ("manual" if kcal is not None else "estimado")
    if kcal is None and minutes is None:
        raise ValidationError("Indica la duración o las kcal netas")
    steps = _num(data.get("steps_in_activity"), "pasos de la sesión", 0, 100000)
    return {"type": t, "description": data.get("description"), "minutes": minutes, "intensity": inten,
            "kcal_net": kcal if src != "estimado" else None, "kcal_source": src if kcal is not None else "estimado",
            "steps_in_activity": None if steps is None else int(steps)}


def add_activity(conn, data, source="web"):
    d = _date(data.get("date"))
    v = _activity_values(data)
    with tx(conn, "add_activity", source, d, payload=data):
        ensure_open(conn, d)
        _ensure_day(conn, d)
        cur = conn.execute(
            "INSERT INTO activities(date,type,description,minutes,intensity,kcal_net,kcal_source,steps_in_activity,"
            "created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?)",
            (d, v["type"], v["description"], v["minutes"], v["intensity"], v["kcal_net"], v["kcal_source"],
             v["steps_in_activity"], ts(), ts()))
        conn.execute("UPDATE days SET rest_day=0 WHERE date=?", (d,))
    return row(conn.execute("SELECT * FROM activities WHERE id=?", (cur.lastrowid,)).fetchone())


def update_activity(conn, aid, data, source="web"):
    a = row(conn.execute("SELECT * FROM activities WHERE id=?", (aid,)).fetchone())
    if not a:
        raise NotFound("Actividad no encontrada")
    merged = dict(a)
    merged.update(data)
    if "kcal_net" in data and data["kcal_net"] in (None, ""):
        merged["kcal_source"] = "estimado"
    elif "kcal_net" in data:
        merged["kcal_source"] = data.get("kcal_source") or "manual"
    v = _activity_values(merged)
    with tx(conn, "update_activity", source, a["date"], ref=aid, payload=data):
        ensure_open(conn, a["date"])
        conn.execute("UPDATE activities SET type=?,description=?,minutes=?,intensity=?,kcal_net=?,kcal_source=?,"
                     "steps_in_activity=?,updated_at=? WHERE id=?",
                     (v["type"], v["description"], v["minutes"], v["intensity"], v["kcal_net"], v["kcal_source"],
                      v["steps_in_activity"], ts(), aid))
    return row(conn.execute("SELECT * FROM activities WHERE id=?", (aid,)).fetchone())


def delete_activity(conn, aid, source="web"):
    a = row(conn.execute("SELECT * FROM activities WHERE id=?", (aid,)).fetchone())
    if not a:
        raise NotFound("Actividad no encontrada")
    with tx(conn, "delete_activity", source, a["date"], ref=aid):
        ensure_open(conn, a["date"])
        conn.execute("UPDATE activities SET deleted_at=? WHERE id=?", (ts(), aid))
    return {"ok": True}


def day_activities(conn, d):
    return rows(conn.execute("SELECT * FROM activities WHERE date=? AND deleted_at IS NULL ORDER BY id", (d,)))


# ------------------------------------------------------------------- gasto ---

def weights_between(conn, a, b):
    return {r["date"]: r["weight_kg"] for r in conn.execute(
        "SELECT date, weight_kg FROM days WHERE weight_kg IS NOT NULL AND date BETWEEN ? AND ? ORDER BY date", (a, b))}


def avg7(conn, d):
    w = weights_between(conn, shift(d, -6), d)
    if not w:
        return None, 0
    return sum(w.values()) / len(w), len(w)


def weight_for_energy(conn, d, s):
    a, n = avg7(conn, d)
    if a is not None:
        return a, "media de %d pesaje%s (7 días)" % (n, "s" if n != 1 else ""), True
    r = conn.execute("SELECT date, weight_kg FROM days WHERE weight_kg IS NOT NULL AND date<? AND date>=? "
                     "ORDER BY date DESC LIMIT 1", (d, shift(d, -30))).fetchone()
    if r:
        return r["weight_kg"], "último pesaje (%s)" % r["date"], True
    r = conn.execute("SELECT date, weight_kg FROM days WHERE weight_kg IS NOT NULL AND date<? ORDER BY date DESC LIMIT 1", (d,)).fetchone()
    if r:
        return r["weight_kg"], "último pesaje (%s)" % r["date"], True
    if s.get("peso_estimado_kg") not in (None, ""):
        return float(s["peso_estimado_kg"]), "peso estimado de perfil (sin pesajes)", False
    return None, "sin pesajes ni peso estimado", False


def activity_kcal(a, kg):
    if a["kcal_net"] is not None:
        return a["kcal_net"], a["kcal_source"]
    met = MET.get(a["type"], MET["otro"]).get(a["intensity"] or "normal", 4.5)
    return max(0.0, (met - 1) * kg * (a["minutes"] or 0) / 60.0), "estimado (MET %.1f neto %.1f)" % (met, met - 1)


def energy(conn, d, intake_kcal=None, day=None, acts=None, raw=False):
    """Gasto estimado = BMR + TEF + NEAT (sin pasos) + pasos netos + ejercicio neto.

    Evita dobles conteos: el ejercicio se calcula NETO sobre reposo (MET − 1),
    y los pasos registrados dentro de una sesión se restan del total de pasos.
    """
    s = settings(conn)
    day = day or get_day_row(conn, d)
    acts = acts if acts is not None else day_activities(conn, d)
    kg, ksrc, measured = weight_for_energy(conn, d, s)
    h = float(s["altura_cm"]) if s.get("altura_cm") not in (None, "") else None
    age, sex = age_on(s, d), (s.get("sexo") or "").upper()[:1]
    missing = [n for n, v in (("peso", kg), ("altura", h), ("edad o fecha de nacimiento", age), ("sexo", sex if sex in ("H", "M") else None)) if v is None]
    bmr = None if missing else 10 * kg + 6.25 * h - 5 * age + (5 if sex == "H" else -161)
    tef = float(s["tef_pct"]) * (intake_kcal or 0)
    # Día a día (NEAT): se elige al cerrar; mientras tanto cuenta uno «normal» (lo mismo que supone el objetivo, para que
    # gasto, balance y «quedan» cuadren entre sí). Días cerrados de antes de esto, sin elegir: también el normal.
    neat_pending = day["neat_kcal"] is None and day.get("status") != "cerrado"
    neat = day["neat_kcal"] if day["neat_kcal"] is not None else float(s["neat_base_kcal"])
    # Los niveles (50/150/300/450) son para unos 75 kg: moverse cuesta en proporción al peso, así que se ajustan a cada persona
    neat_f = 1.0 if kg is None else max(0.6, min(1.4, kg / 75))
    if any(abs(neat - v) < 1 for _k, _l, v in NEAT_LEVELS) or abs(neat - float(s["neat_base_kcal"])) < 1:
        neat *= neat_f
    stride_m = (h or 170) * float(s["factor_zancada"]) / 100
    # Pasos de los entrenos: lo corrido y andado en un entreno ya va en sus kcal, así que esos pasos no cuentan en el gasto por
    # pasos. Se estiman con la distancia de cada ejercicio de correr o andar (corriendo, la zancada es ~1,45 veces la de andar);
    # el contador del día sigue teniendo todos los pasos. Si la persona indica los pasos de una sesión, mandan esos.
    auto, steps_wk = {}, []
    if day["steps"]:
        wk = {}
        # Genérico: todo ejercicio con distancia es a pie (correr, andar, trineo, granjero, zancadas…), salvo las máquinas y
        # deportes que no lo son (remo, esquí, bici, natación…). Corriendo si el nombre lo dice o, si no, si va a ≥ 6,5 km/h.
        for r in conn.execute("SELECT w.id AS wid, w.activity_id, w.title, w.start_time, w.duration_min, e.name, SUM(s.distance_m) AS dist, "
                              "SUM(CASE WHEN s.seconds > 0 THEN s.distance_m END) AS dist_t, SUM(CASE WHEN s.seconds > 0 THEN s.seconds END) AS secs "
                              "FROM workouts w JOIN workout_exercises e ON e.workout_id=w.id JOIN workout_sets s ON s.exercise_id=e.id "
                              "WHERE w.date=? AND w.deleted_at IS NULL AND w.activity_id IS NOT NULL AND s.distance_m > 0 GROUP BY w.id, e.id", (d,)):
            nm = _norm(r["name"])
            if re.search(r"remo|row|esqu|ski|bici|bike|cicl|cycl|spin|nata|swim|kayak|canoa|pirag|elipt|ellipt|patin|skate", nm):
                continue
            kmh = r["dist_t"] / r["secs"] * 3.6 if r["secs"] else None
            run = bool(re.search(r"corr|carrera|run\b|running|trot|jog|sprint", nm)) or (
                not re.search(r"camin|andar|walk|paseo|marcha|senderis|zancad|lunge|trineo|sled|granjer|farmer", nm) and kmh is not None and kmh >= 6.5)
            x = wk.setdefault(r["activity_id"], {"workout_id": r["wid"], "activity_id": r["activity_id"], "title": r["title"], "start_time": r["start_time"],
                                                 "duration_min": r["duration_min"], "run_km": 0.0, "walk_km": 0.0, "steps": 0.0})
            x["run_km" if run else "walk_km"] += r["dist"] / 1000
            x["steps"] += r["dist"] / (stride_m * (1.45 if run else 1))
        # Si el móvil manda los pasos por tramos, nunca más de los que contó durante el entreno (si no lo llevabas encima, 0)
        bk = rows(conn.execute("SELECT start, end, steps FROM steps_v WHERE substr(start,1,10)=? AND (julianday(end)-julianday(start))*24 <= 1.01", (d,)))
        def _recorded(x):
            if not bk or not x["start_time"] or not x["duration_min"]:
                return None
            from datetime import datetime as _dt, timedelta as _td
            t0 = _dt.fromisoformat("%sT%s:00" % (d, x["start_time"][:5])); t1 = t0 + _td(minutes=float(x["duration_min"]))
            tot = 0.0
            for b_ in bk:
                b0 = _dt.fromisoformat(b_["start"][:19]); b1 = _dt.fromisoformat((b_["end"] or b_["start"])[:19])
                span = max((b1 - b0).total_seconds(), 60)
                ov = (min(t1, b1) - max(t0, b0)).total_seconds()
                if ov > 0:
                    tot += b_["steps"] * min(1, ov / span)
            return tot
        # Con pasos por tramos (reloj o móvil), TODOS los pasos del rato del entreno son del entreno (correr, andar entre máquinas,
        # trineo…): su gasto ya va en las kcal del entreno, así que salen del gasto por pasos. Sin tramos, se estiman por la distancia.
        for w_ in conn.execute("SELECT id, activity_id, title, start_time, duration_min FROM workouts WHERE date=? AND deleted_at IS NULL "
                               "AND activity_id IS NOT NULL AND start_time IS NOT NULL", (d,)):
            if w_["activity_id"] not in wk:
                wk[w_["activity_id"]] = {"workout_id": w_["id"], "activity_id": w_["activity_id"], "title": w_["title"], "start_time": w_["start_time"],
                                         "duration_min": w_["duration_min"], "run_km": 0.0, "walk_km": 0.0, "steps": 0.0}
        for x in list(wk.values()):
            rec = _recorded(x)
            if rec is not None:
                x["recorded"] = int(round(rec))
                x["steps"] = rec
            elif not x["steps"]:
                del wk[x["activity_id"]]
                continue
            x.update(steps=int(round(x["steps"])), run_km=round(x["run_km"], 2), walk_km=round(x["walk_km"], 2))
            auto[x["activity_id"]] = x["steps"]
            steps_wk.append(x)
    steps_in_acts = min(day["steps"] or 0, sum(a["steps_in_activity"] if a["steps_in_activity"] is not None else
                        auto.get(a["id"], 0) for a in acts))
    if day["steps"] is None or kg is None:
        steps_kcal, eff_steps = None, None
    else:
        eff_steps = max(0, day["steps"] - steps_in_acts)
        steps_kcal = eff_steps * stride_m / 1000 * kg * float(s["kcal_por_kg_km"])
    ex = []
    for a in acts:
        k, src = activity_kcal(a, kg) if kg is not None or a["kcal_net"] is not None else (0, "falta el peso")
        ex.append({"id": a["id"], "type": a["type"], "kcal": round(k), "source": src, "description": a["description"], "minutes": a["minutes"]})
    ex_raw = sum(x["kcal"] for x in ex)
    steps_raw = steps_kcal
    # Calibración (lo que la báscula dice que el modelo se equivoca): base ±kcal, factor de pasos y de entrenos
    cal_a = 0.0 if raw else float(s.get("cal_ajuste_kcal") or 0)
    cal_p = 1.0 if raw else float(s.get("cal_pasos_factor") or 1)
    cal_e = 1.0 if raw else float(s.get("cal_ejercicio_factor") or 1)
    if steps_kcal is not None:
        steps_kcal *= cal_p
    if cal_e != 1:
        for x in ex:
            x["kcal"] = round(x["kcal"] * cal_e)
    ex_total = sum(x["kcal"] for x in ex)
    total = None if bmr is None else bmr + tef + neat + (steps_kcal or 0) + ex_total + cal_a
    # Hoy (abierto): lo gastado HASTA AHORA. Metabolismo, día a día y ajuste de la calibración van por la parte del día que ha
    # pasado; pasos, entrenos y digestión ya son lo que llevas.
    now = None
    if d == today() and day.get("status") != "cerrado" and bmr is not None:
        from .db import now_local
        t = now_local()
        f = min(1.0, (t.hour * 3600 + t.minute * 60 + t.second) / 86400)
        now = {"hora": t.strftime("%H:%M"), "frac": round(f, 4), "bmr": round(bmr * f), "neat": round(neat * f), "cal": round(cal_a * f),
               "total": round(bmr * f + tef + neat * f + (steps_kcal or 0) + ex_total + cal_a * f)}
    return {
        "now": now,
        "steps_kcal_raw": None if steps_raw is None else round(steps_raw), "exercise_kcal_raw": round(ex_raw),
        "calibration": {"ajuste_kcal": round(cal_a), "pasos_factor": cal_p, "ejercicio_factor": cal_e},
        "weight_used_kg": None if kg is None else round(kg, 2), "weight_source": ksrc, "weight_measured": measured,
        "missing_profile": missing,
        "bmr": None if bmr is None else round(bmr), "tef": round(tef), "neat": round(neat),
        "neat_source": (neat_label(day["neat_kcal"]) or "elegido para el día") if day["neat_kcal"] is not None else ("normal de momento: se elige al cerrar el día" if neat_pending else "normal"),
        "neat_pending": neat_pending, "neat_factor": round(neat_f, 2),
        "neat_set": day["neat_kcal"] is not None,
        "steps": day["steps"], "steps_effective": eff_steps, "steps_in_activities": steps_in_acts, "steps_auto_sessions": auto, "steps_workouts": steps_wk,
        "steps_kcal": None if steps_kcal is None else round(steps_kcal),
        "exercise": ex, "exercise_kcal": round(ex_total),
        "total": None if total is None else round(total), "complete": steps_kcal is not None and bmr is not None,
        "stride_m": round(stride_m, 3), "kcal_per_kg_km": float(s["kcal_por_kg_km"]),
        "method": "Mifflin-St Jeor + TEF %.0f %% + NEAT + pasos netos (%.2f kcal/kg/km, zancada %.2f m) + ejercicio neto (MET−1)"
                  % (float(s["tef_pct"]) * 100, float(s["kcal_por_kg_km"]), stride_m),
    }


# --------------------------------------------------------------- resumen día ---

def open_days(conn):
    """Días anteriores a hoy (desde el inicio del seguimiento) con algo apuntado y sin cerrar."""
    return [r[0] for r in conn.execute(
        "SELECT DISTINCT e.date FROM entries e LEFT JOIN days dd ON dd.date = e.date "
        "WHERE e.deleted_at IS NULL AND e.date >= ? AND e.date < ? AND COALESCE(dd.status, 'abierto') = 'abierto' "
        "ORDER BY e.date", (tracking_start(conn), today()))]


def day_state(conn, d=None):
    d = _date(d)
    day = get_day_row(conn, d)
    entries = day_entries(conn, d)
    acts = day_activities(conn, d)
    totals = N.total([N.nutr(e["kcal"], e["protein_g"], e["carbs_g"], e["fat_g"], e["missing"]) for e in entries])
    meals = {}
    for m in MEALS:
        es = [e for e in entries if e["meal"] == m]
        meals[m] = {"label": MEAL_LABEL[m], "entries": es,
                    "totals": N.rounded(N.total([N.nutr(e["kcal"], e["protein_g"], e["carbs_g"], e["fat_g"], e["missing"]) for e in es]))}
    tgt = target_for(conn, d)
    en = energy(conn, d, totals["kcal"], day, acts)
    a7, n7 = avg7(conn, d)
    closure = None
    if day["status"] == "cerrado":
        c = conn.execute("SELECT * FROM closures WHERE date=? ORDER BY version DESC LIMIT 1", (d,)).fetchone()
        if c:
            closure = {"version": c["version"], "closed_at": c["closed_at"], "forced": c["forced"],
                       "summary": json.loads(c["summary"]), "warnings": json.loads(c["warnings"] or "[]")}
    n_closures = conn.execute("SELECT COUNT(*) FROM closures WHERE date=?", (d,)).fetchone()[0]
    west = None if day["weight_kg"] is not None else weight_estimates(conn, d, d).get(d)
    return {
        "date": d, "today": today(), "day": day, "status": day["status"], "meals": meals,
        "totals": N.rounded(totals), "target": tgt, "energy": en,
        "balance": None if totals["kcal"] is None or en["total"] is None else round(totals["kcal"] - en["total"]),
        "activities": acts, "avg7": None if a7 is None else round(a7, 2), "avg7_n": n7,
        "weight_interp": None if west is None else round(west, 2),
        "weight_est_fit": day["weight_kg"] is None and any(k > d for k in weights_between(conn, d, "9999-12-31")),
        "approx_kcal": round(sum(e["kcal"] or 0 for e in entries if e["quality"] not in ("etiqueta", "historico"))),
        "entry_count": len(entries), "open_days": open_days(conn), "today_entry_count": len(entries) if d == today() else conn.execute("SELECT COUNT(*) FROM entries WHERE date=? AND deleted_at IS NULL", (today(),)).fetchone()[0], "closure": closure, "closure_count": n_closures, "rev": rev(conn),
        "alcohol": day_alcohol(conn, d, entries), "ciclo": _cycle_brief(conn, d),
        "steps_hours": steps_hours(conn, d), "supplements": supplements(conn, d), "supplements_taken": supplements_taken(conn, d), "supplements_counts": supplements_counts(conn, d), "party": bool(day.get("party")) if isinstance(day, dict) else False, "sessions": hc_sessions(conn, d), "sleep": _sleep_brief(conn, d), "neat_hint": _neat_hint(conn, d, en), "neat_levels": [{"key": k, "label": l, "kcal": v, "kcal_adj": round(v * (en.get("neat_factor") or 1))} for k, l, v in NEAT_LEVELS],
    }


def _cycle_brief(conn, d):
    """Lo del ciclo para Hoy (None si no está activado)."""
    from . import ciclo as CY
    try:
        c = CY.cfg(conn)
        if not c["activo"]:
            return None
        sm = CY.summary(conn, d, d, d)
        return {"metodo": sm["metodo"], "prediccion": sm.get("prediccion"), "pildora": sm.get("pildora"), "apuntado": sm.get("hoy_apuntado"),
                "relaciones": sm["ajustes"]["relaciones"] == "1"}
    except Exception:
        return None


def _fmt(x, nd=0):
    if x is None:
        return "?"
    return ("{:,.%df}" % nd).format(x).replace(",", "X").replace(".", ",").replace("X", ".")


def close_check(conn, d):
    st = day_state(conn, d)
    w = []
    day = st["day"]
    # (sin peso del día no es un aviso: a esa hora ya no se puede pesar y se interpola entre pesajes)
    if day["steps"] is None:
        w.append({"level": "importante", "code": "pasos", "text": "Faltan los pasos (si no anduviste, pon 0): sin ellos el gasto queda incompleto"})
    # «cómo fue el día» no es un aviso: es obligatorio elegirlo para cerrar (needs_neat)
    # (sin entreno no es un aviso: el día cuenta como descanso; sí lo es si el móvil dice que entrenó y falta el entreno)
    from . import watch as W
    for x in W.detected(conn, d):
        if x["estado"] == "pendiente":
            w.append({"level": "importante", "code": "entreno", "id": x["id"], "text": "Entreno detectado sin subir%s: %s–%s · %d min · %s" % (
                " «%s»" % x["titulo"] if x["titulo"] else "", x["inicio"], x["fin"], x["minutos"], x["origen"]),
                "agente": "id %d: súbelo, asócialo a uno ya subido o descártalo (gestionar_entreno_detectado)" % x["id"]})
    if st["entry_count"] == 0:
        w.append({"level": "importante", "code": "comidas", "text": "No hay comidas registradas"})
    else:
        empty = [MEAL_LABEL[m] for m in ("almuerzo", "cena") if not st["meals"][m]["entries"]]
        if empty:
            w.append({"level": "info", "code": "franjas", "text": "Sin registros en: %s" % ", ".join(empty)})
    incompletes = [e for m in MEALS for e in st["meals"][m]["entries"] if e["missing"]]
    for e in incompletes:
        miss = ", ".join({"kcal": "kcal", "protein_g": "P", "carbs_g": "C", "fat_g": "G"}[f] for f in e["missing"])
        w.append({"level": "importante" if "kcal" in e["missing"] else "info", "code": "incompleto",
                  "text": "%s: faltan %s" % (e["name"], miss), "entry_id": e["id"]})
    sups = [x for x in supplements(conn, d) if x.get("due")]  # solo los que tocaban ese día
    if sups:
        cnt = supplements_counts(conn, d)
        for x in sups:  # lo normal es que sí, se pregunta uno a uno (y por cada toma si son dos)
            n = len(cnt.get(x["id"], []))
            if n < x["doses"]:
                when = (" " + x["dose_labels"][n]) if x["dose_labels"] else " hoy"
                w.append({"level": "info", "code": "suplementos", "text": "¿Has tomado %s%s?" % (x["name"].lower(), when), "supplements": [x]})
    # (los productos «sin datos oficiales» o aproximados no son un aviso: muchos nunca tendrán etiqueta)
    auto = st["energy"].get("steps_auto_sessions") or {}
    for a in st["activities"]:
        if a["type"] in STEP_TYPES and a["steps_in_activity"] is None and day["steps"] and a["id"] not in auto \
                and not conn.execute("SELECT 1 FROM workouts WHERE activity_id=? AND deleted_at IS NULL", (a["id"],)).fetchone():
            w.append({"level": "info", "code": "doble_conteo",
                      "text": "%s: si el contador de pasos incluye la sesión, indica sus pasos para no contarlos dos veces" % a["type"].capitalize()})
    return {"date": d, "warnings": w, "has_important": any(x["level"] == "importante" for x in w), "needs_neat": day.get("neat_kcal") is None,
            "neat_hint": st.get("neat_hint"),
            "summary": build_summary(conn, d, st)}


def build_summary(conn, d, st=None):
    st = st or day_state(conn, d)
    t, tgt, en = st["totals"], st["target"], st["energy"]
    diffs = {}
    if tgt:
        diffs = {
            "kcal": None if t["kcal"] is None or not tgt["kcal"] else round(t["kcal"] - tgt["kcal"]),
            "protein_g": None if t["protein_g"] is None or tgt["protein_g"] is None else round(t["protein_g"] - tgt["protein_g"], 1),
            "carbs_g": None if t["carbs_g"] is None or tgt["carbs_g"] is None else round(t["carbs_g"] - tgt["carbs_g"], 1),
        }
        if t["fat_g"] is not None and tgt["fat_min_g"] is not None:
            diffs["fat_g"] = round(t["fat_g"] - tgt["fat_min_g"], 1) if t["fat_g"] < tgt["fat_min_g"] else (
                round(t["fat_g"] - tgt["fat_max_g"], 1) if t["fat_g"] > tgt["fat_max_g"] else 0)
    entries = [e for m in MEALS for e in st["meals"][m]["entries"]]
    est_kcal = sum(e["kcal"] or 0 for e in entries if e["kind"] == "estimacion" and e.get("quality") != "etiqueta")
    obs = []
    if tgt and diffs.get("protein_g") is not None and diffs["protein_g"] < -15:
        obs.append("Proteína %s g por debajo del objetivo." % _fmt(-diffs["protein_g"]))
    if tgt and diffs.get("kcal") is not None and abs(diffs["kcal"]) >= 300:
        obs.append("%s kcal %s del objetivo." % (_fmt(abs(diffs["kcal"])), "por encima" if diffs["kcal"] > 0 else "por debajo"))
    if diffs.get("fat_g"):
        obs.append("Grasas: %s g %s del rango." % (_fmt(abs(diffs["fat_g"])), "por debajo" if diffs["fat_g"] < 0 else "por encima"))
    if t["kcal"] and est_kcal / t["kcal"] > 0.25:
        obs.append("%d %% de las kcal vienen de estimaciones puntuales: el total tiene más incertidumbre." % round(100 * est_kcal / t["kcal"]))
    if t["missing"]:
        obs.append("Macros incompletos en %d entrada(s): los totales son mínimos." % sum(1 for e in entries if e["missing"]))
    w = st["day"]["weight_kg"]
    if w is not None and st["avg7"] is not None and st["avg7_n"] >= 4 and abs(w - st["avg7"]) >= 0.8:
        obs.append("Peso %s kg %s de la media de 7 días: probablemente agua/glucógeno/sal, no grasa."
                   % (_fmt(abs(w - st["avg7"]), 1), "por encima" if w > st["avg7"] else "por debajo"))
    if not en["complete"]:
        obs.append("Gasto incompleto: faltan pasos.")
    return {
        "date": d, "intake": t, "target": tgt, "diffs": diffs,
        "meals": {m: st["meals"][m]["totals"] for m in MEALS},
        "energy": en, "balance": st["balance"],
        "weight_kg": w, "avg7": st["avg7"], "steps": st["day"]["steps"],
        "activities": [{"type": a["type"], "minutes": a["minutes"], "intensity": a["intensity"],
                        "description": a["description"]} for a in st["activities"]],
        "rest_day": st["day"]["rest_day"],
        "entries": [{"meal": e["meal"], "time": e["time"], "name": e["name"], "qty": e["unit_label"],
                     "kcal": e["kcal"], "protein_g": e["protein_g"], "carbs_g": e["carbs_g"], "fat_g": e["fat_g"],
                     "missing": e["missing"], "quality": e["quality"], "kind": e["kind"]} for e in entries],
        "estimate_kcal": round(est_kcal), "observations": obs[:5],
    }


def close_day(conn, d, force=False, source="web"):
    d = _date(d)
    chk = close_check(conn, d)
    if get_day_row(conn, d)["status"] == "cerrado":
        raise ClosedDayError("El día %s ya está cerrado" % d)
    if chk["needs_neat"] and chk.get("neat_hint"):  # con reloj: el día a día sugerido (si no se ha elegido otro)
        conn.execute("UPDATE days SET neat_kcal=?, updated_at=? WHERE date=?", (chk["neat_hint"]["kcal"], ts(), d))
        chk["needs_neat"] = False
    if chk.get("neat_hint"):  # lo que se sugirió (con sus números), para poder ver luego qué se sugirió y qué se eligió
        conn.execute("UPDATE days SET neat_hint=? WHERE date=?", (json.dumps(chk["neat_hint"], ensure_ascii=False), d))
    if chk["needs_neat"]:
        raise ValidationError("Antes de cerrar hay que elegir cómo fue el día (sin contar los pasos): cama, casa, ligero, normal, activo o muy activo")
    pend = [w for w in chk["warnings"] if w.get("code") == "entreno"]
    if pend:  # ni forzando: un entreno detectado se sube, se asocia o se descarta antes de cerrar
        raise ValidationError("Antes de cerrar hay que resolver el entreno detectado (súbelo, asócialo o descártalo): " + "; ".join(w["text"] for w in pend))
    if chk["has_important"] and not force:
        return {"closed": False, "needs_confirmation": True, **chk}
    with tx(conn, "close_day", source, d, payload={"force": force}):
        _ensure_day(conn, d)
        v = conn.execute("SELECT COALESCE(MAX(version),0)+1 FROM closures WHERE date=?", (d,)).fetchone()[0]
        conn.execute("INSERT INTO closures(date,version,closed_at,forced,warnings,summary) VALUES(?,?,?,?,?,?)",
                     (d, v, ts(), 1 if chk["has_important"] else 0, json.dumps(chk["warnings"], ensure_ascii=False),
                      json.dumps(chk["summary"], ensure_ascii=False)))
        conn.execute("UPDATE days SET status='cerrado', closed_at=?, updated_at=? WHERE date=?", (ts(), ts(), d))
    try:  # con cada día cerrado se revisa la calibración (se aplica sola como mucho una vez por semana)
        calibration(conn)
    except Exception:
        pass
    return {"closed": True, "version": v, **chk}


def reopen_day(conn, d, reason=None, source="web"):
    d = _date(d)
    if get_day_row(conn, d)["status"] != "cerrado":
        raise ValidationError("El día %s no está cerrado" % d)
    with tx(conn, "reopen_day", source, d, payload={"reason": reason}):
        conn.execute("UPDATE days SET status='abierto', updated_at=? WHERE date=?", (ts(), d))
        conn.execute("UPDATE closures SET reopened_at=?, reopen_reason=? WHERE date=? AND reopened_at IS NULL",
                     (ts(), reason, d))
    return {"ok": True, "date": d}


def summary_text(s):
    """Resumen compacto para el chat."""
    t, tg, en = s["intake"], s["target"] or {}, s["energy"]
    L = ["Resumen %s" % s["date"]]
    mark = lambda f: "*" if f in t["missing"] else ""
    L.append("Ingesta: %s%s kcal · P %s%s · C %s%s · G %s%s" % (
        _fmt(t["kcal"]), mark("kcal"), _fmt(t["protein_g"]), mark("protein_g"), _fmt(t["carbs_g"]), mark("carbs_g"),
        _fmt(t["fat_g"]), mark("fat_g")))
    if tg:
        L.append("Objetivo: %s kcal · P %s · C %s · G %s–%s  →  dif. %s kcal, P %s g" % (
            _fmt(tg.get("kcal")), _fmt(tg.get("protein_g")), _fmt(tg.get("carbs_g")), _fmt(tg.get("fat_min_g")),
            _fmt(tg.get("fat_max_g")), _fmt(s["diffs"].get("kcal")), _fmt(s["diffs"].get("protein_g"))))
    L.append("Gasto estimado: %s kcal (BMR %s + TEF %s + NEAT %s + pasos %s + ejercicio %s)%s" % (
        _fmt(en["total"]), _fmt(en["bmr"]), _fmt(en["tef"]), _fmt(en["neat"]), _fmt(en["steps_kcal"]),
        _fmt(en["exercise_kcal"]), "" if en["complete"] else " — incompleto"))
    L.append("Balance estimado: %s kcal" % _fmt(s["balance"]))
    L.append("Peso: %s kg (media 7 d: %s) · Pasos: %s · Actividad: %s" % (
        _fmt(s["weight_kg"], 1), _fmt(s["avg7"], 2), _fmt(s["steps"]),
        ", ".join("%s %s min %s" % (a["type"], _fmt(a["minutes"]), a["intensity"]) for a in s["activities"])
        or ("descanso" if s["rest_day"] == 1 else "—")))
    for o in s["observations"]:
        L.append("· " + o)
    if t["missing"]:
        L.append("(* total mínimo: hay macros desconocidos)")
    return "\n".join(L)


# ------------------------------------------------------------ estadísticas ---

def history(conn, a, b):
    """Fila por día con datos entre a y b (inclusive)."""
    dates = set(r[0] for r in conn.execute("SELECT date FROM days WHERE date BETWEEN ? AND ?", (a, b)))
    dates |= set(r[0] for r in conn.execute(
        "SELECT DISTINCT date FROM entries WHERE deleted_at IS NULL AND date BETWEEN ? AND ?", (a, b)))
    out = []
    for d in sorted(dates):
        st = day_state(conn, d)
        out.append({
            "date": d, "status": st["status"], "kcal": st["totals"]["kcal"], "protein_g": st["totals"]["protein_g"],
            "carbs_g": st["totals"]["carbs_g"], "fat_g": st["totals"]["fat_g"], "missing": st["totals"]["missing"],
            "entries": st["entry_count"], "approx_kcal": st["approx_kcal"], "weight_kg": st["day"]["weight_kg"], "avg7": st["avg7"],
            "steps": st["day"]["steps"], "tdee": st["energy"]["total"], "tdee_complete": st["energy"]["complete"],
            "balance": st["balance"], "target_kcal": (st["target"] or {}).get("kcal"),
            "steps_in_acts": (st["energy"] or {}).get("steps_in_activities") or 0,
            "parts": {k: (st["energy"] or {}).get(f) for k, f in (("bmr", "bmr"), ("neat", "neat"), ("pasos", "steps_kcal"), ("entreno", "exercise_kcal"), ("tef", "tef"))},
            "target_protein_g": (st["target"] or {}).get("protein_g"), "target_carbs_g": (st["target"] or {}).get("carbs_g"),
            "target_fat_g": (st["target"] or {}).get("fat_mid_g"),
            "training": ", ".join(x["type"] for x in st["activities"]), "party": bool(st.get("party")),
        })
    return out


def _mean(xs):
    xs = [x for x in xs if x is not None]
    return sum(xs) / len(xs) if xs else None


def weekly(conn, weeks=12):
    end = parse_date(today())
    start = end - timedelta(days=end.weekday()) - timedelta(weeks=weeks - 1)
    hist = history(conn, start.isoformat(), end.isoformat())
    by = {}
    for h in hist:
        dd = parse_date(h["date"])
        wk = (dd - timedelta(days=dd.weekday())).isoformat()
        by.setdefault(wk, []).append(h)
    out, prev_w = [], None
    for wk in sorted(by):
        hs = by[wk]
        logged = [h for h in hs if h["entries"] > 0]
        w = _mean([h["weight_kg"] for h in hs])
        out.append({
            "week": wk, "days": len(hs), "days_logged": len(logged),
            "days_closed": sum(1 for h in hs if h["status"] == "cerrado"),
            "kcal": _mean([h["kcal"] for h in logged]), "protein_g": _mean([h["protein_g"] for h in logged]),
            "carbs_g": _mean([h["carbs_g"] for h in logged]), "fat_g": _mean([h["fat_g"] for h in logged]),
            "weight": w, "weight_n": sum(1 for h in hs if h["weight_kg"] is not None),
            "weight_delta": None if w is None or prev_w is None else w - prev_w,
            "tdee": _mean([h["tdee"] for h in logged if h["tdee_complete"]]),
            "balance": _mean([h["balance"] for h in logged if h["tdee_complete"]]),
            "steps": _mean([h["steps"] for h in hs]),
            "approx_pct": (lambda k: None if not k else round(100 * sum(h["approx_kcal"] or 0 for h in logged) / k))(sum(h["kcal"] or 0 for h in logged)),
        })
        if w is not None:
            prev_w = w
    for o in out:
        for k in ("kcal", "protein_g", "carbs_g", "fat_g", "tdee", "balance", "steps"):
            if o[k] is not None:
                o[k] = round(o[k])
        for k in ("weight", "weight_delta"):
            if o[k] is not None:
                o[k] = round(o[k], 2)
    return out


def daterange(a, b):
    d = a
    while d <= b:
        yield d
        d = shift(d, 1)


def _solve(A, b):
    """Resuelve A·x = b (Gauss con pivote). A pequeña y simétrica definida positiva."""
    n = len(b)
    M = [list(map(float, A[i])) + [float(b[i])] for i in range(n)]
    for c in range(n):
        p = max(range(c, n), key=lambda r: abs(M[r][c]))
        M[c], M[p] = M[p], M[c]
        if abs(M[c][c]) < 1e-12:
            raise ValueError("sistema singular")
        for r in range(n):
            if r != c:
                f = M[r][c] / M[c][c]
                for k in range(c, n + 1):
                    M[r][k] -= f * M[c][k]
    return [M[i][n] / M[i][i] for i in range(n)]


def _inv(A):
    n = len(A)
    cols = [_solve(A, [1.0 if i == j else 0.0 for i in range(n)]) for j in range(n)]
    return [[cols[j][i] for j in range(n)] for i in range(n)]


CAL_PRIOR = {"a": 250.0, "p": 0.35, "e": 0.35}   # incertidumbre de partida: ±250 kcal/día de base, ±35 % pasos y entrenos
CAL_SIGMA_KG = 0.6                                # ruido diario del peso (agua, glucógeno, comida en el intestino)


def calibration(conn, days=56, apply=True):
    """Calibra el gasto con la báscula: si se apunta todo lo que se come y se pesa por la mañana, el peso tiene que seguir
    al balance acumulado. Para cada tramo de días seguidos con la comida completa:
        7700·peso(t) − Σ(ingesta − gasto del modelo) = K − a·días − β·Σ kcal de pasos − γ·Σ kcal de entreno + ruido
    a = error del gasto base (metabolismo + día a día), β y γ = error relativo de pasos y entrenos. Se estima con una
    regresión bayesiana (parte de «el modelo acierta» y se mueve solo lo que los datos justifican): los días sin entreno
    separan pasos de base, los días con pocos pasos separan base de pasos, etc. Si `cal_auto`, se aplica una vez por semana."""
    s = settings(conn)
    b = today()
    a0 = shift(b, -(days - 1))
    rows = []
    from . import ciclo as CY
    retain = CY.retention_days(conn, a0, b)  # los días antes de la regla el peso sube por retención: no cuentan
    for d in daterange(a0, b):
        day = get_day_row(conn, d)
        ents = day_entries(conn, d)
        tot = N.total([N.nutr(e["kcal"], e["protein_g"], e["carbs_g"], e["fat_g"], e["missing"]) for e in ents])
        ok = bool(ents) and tot["kcal"] is not None and "kcal" not in tot["missing"] and day.get("status") == "cerrado"
        en = energy(conn, d, tot["kcal"], day, raw=True) if ok else None
        ok = ok and en is not None and en["complete"]
        rows.append({"date": d, "ok": ok, "kcal": tot["kcal"], "w": None if d in retain else day["weight_kg"],
                     "model": en and en["total"], "steps": en and (en["steps_kcal_raw"] or 0), "ex": en and en["exercise_kcal_raw"]})
    # tramos de días seguidos con comida completa; el peso de la mañana del día t refleja lo comido hasta t−1
    obs, seg, cum = [], -1, None
    for i, r in enumerate(rows):
        if cum is not None and r["w"] is not None:
            obs.append((seg, cum[0], cum[1], cum[2], cum[3], 7700 * r["w"] - cum[4], r["date"]))
        if r["ok"]:
            if cum is None:
                seg += 1
                if r["w"] is None:  # el tramo empieza con un pesaje
                    continue
                cum = [0, 0.0, 0.0, 0.0, 0.0]
                obs.append((seg, 0, 0.0, 0.0, 0.0, 7700 * r["w"], r["date"]))
            cum = [cum[0] + 1, cum[1] + r["steps"], cum[2] + r["ex"], cum[3], cum[4] + r["kcal"] - r["model"]]
        else:
            cum = None
    nseg = seg + 1
    used_days = sum(1 for r in rows if r["ok"])
    res = {"window_days": days, "days_used": used_days, "weights": sum(1 for r in rows if r["w"] is not None), "ready": False,
           "applied": {k: float(s[k]) for k in ("cal_ajuste_kcal", "cal_pasos_factor", "cal_ejercicio_factor")},
           "auto": s.get("cal_auto") == "1", "updated": get_setting(conn, "cal_fecha"), "params": {k: s[k] for k in CAL_DEFAULTS},
           "defaults": CAL_DEFAULTS}
    # vieja estimación (por compatibilidad): mantenimiento observado con la pendiente del peso
    hist = [r for r in rows[-28:]]
    ws = [(parse_date(r["date"]).toordinal(), r["w"]) for r in hist if r["w"] is not None]
    logged = [r for r in hist if r["ok"]]
    if len(logged) >= 14 and len(ws) >= 10:
        mx = sum(x for x, _ in ws) / len(ws); my = sum(y for _, y in ws) / len(ws)
        slope = sum((x - mx) * (y - my) for x, y in ws) / max(1e-9, sum((x - mx) ** 2 for x, _ in ws))
        intake = sum(r["kcal"] for r in logged) / len(logged)
        res.update({"intake_avg": round(intake), "slope_kg_week": round(slope * 7, 2), "observed_maintenance": round(intake - slope * 7700),
                    "model_tdee_avg": round(sum(r["model"] for r in logged) / len(logged))})
    per_seg = [sum(1 for o in obs if o[0] == k) for k in range(nseg)]
    good = [k for k in range(nseg) if per_seg[k] >= 2]
    if used_days < 10 or sum(per_seg[k] for k in good) < 8:
        res["reason"] = "Hacen falta unas 2 semanas de días cerrados con la comida completa y pesajes por la mañana (llevas %d días y %d pesajes)." % (used_days, res["weights"])
        return res
    # regresión bayesiana: parámetros [a, β, γ, K_tramo…]
    idx = {k: 3 + n for n, k in enumerate(good)}
    P = 3 + len(good)
    XtX = [[0.0] * P for _ in range(P)]
    Xty = [0.0] * P
    sig2 = (7700 * CAL_SIGMA_KG) ** 2
    for sg, nd, sst, sex, _x, y, _d in obs:
        if sg not in idx:
            continue
        x = [0.0] * P
        x[0], x[1], x[2], x[idx[sg]] = -nd, -sst, -sex, 1.0
        for i in range(P):
            if x[i]:
                Xty[i] += x[i] * y / sig2
                for j in range(P):
                    if x[j]:
                        XtX[i][j] += x[i] * x[j] / sig2
    for i, pr in enumerate((CAL_PRIOR["a"], CAL_PRIOR["p"], CAL_PRIOR["e"])):
        XtX[i][i] += 1 / pr ** 2
    for i in range(3, P):
        XtX[i][i] += 1e-12
    try:
        mean = _solve(XtX, Xty)
        cov = _inv(XtX)
    except ValueError:
        res["reason"] = "No se puede calcular todavía"
        return res
    sd = [max(0.0, cov[i][i]) ** 0.5 for i in range(3)]
    est = {"cal_ajuste_kcal": round(mean[0] / 10) * 10, "cal_pasos_factor": round(1 + mean[1], 2), "cal_ejercicio_factor": round(1 + mean[2], 2)}
    est["cal_pasos_factor"] = max(0.5, min(1.6, est["cal_pasos_factor"]))
    est["cal_ejercicio_factor"] = max(0.5, min(1.6, est["cal_ejercicio_factor"]))
    est["cal_ajuste_kcal"] = max(-600, min(600, est["cal_ajuste_kcal"]))
    shrink = [1 - sd[0] / CAL_PRIOR["a"], 1 - sd[1] / CAL_PRIOR["p"], 1 - sd[2] / CAL_PRIOR["e"]]  # cuánto han aprendido los datos (0–1)
    res.update({"ready": True, "estimate": est, "sd": {"cal_ajuste_kcal": round(sd[0]), "cal_pasos_factor": round(sd[1], 2), "cal_ejercicio_factor": round(sd[2], 2)},
                "learned": {"cal_ajuste_kcal": round(shrink[0], 2), "cal_pasos_factor": round(shrink[1], 2), "cal_ejercicio_factor": round(shrink[2], 2)}})
    upd = res["updated"]
    if apply and res["auto"] and (not upd or (parse_date(b) - parse_date(upd)).days >= 7):
        with tx(conn, "calibrar", "sistema", payload=est):
            for k, v in est.items():
                conn.execute("INSERT INTO settings(key,value,updated_at) VALUES(?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at",
                             (k, str(v), ts()))
            conn.execute("INSERT INTO settings(key,value,updated_at) VALUES('cal_fecha',?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at", (b, ts()))
        res["applied"] = dict(est)
        res["updated"] = b
    return res


def expected_weights(hist):
    """Peso esperado por el modelo (con la calibración aplicada), a partir de history(): parte de la media de 7 días y
    suma cada día (ingesta − gasto)/7700; donde falta la comida de un día (o el día no está cerrado: puede estar a medias)
    se corta y vuelve a empezar desde el peso real."""
    out, cur = {}, None
    for h in hist:
        if cur is None and h["avg7"] is not None:
            cur = h["avg7"]
        if cur is not None:
            out[h["date"]] = round(cur, 2)
        ok = h["status"] == "cerrado" and h["entries"] > 0 and h["kcal"] is not None and "kcal" not in (h["missing"] or []) and h["tdee"] is not None and h["tdee_complete"]
        cur = cur + (h["kcal"] - h["tdee"]) / 7700 if (ok and cur is not None) else None
    return out


def weight_at(allw, d):
    """Peso de una fecha entre dos pesajes (interpolación lineal). None fuera del primer/último pesaje."""
    ks = sorted(allw)
    if not ks or d < ks[0] or d > ks[-1]:
        return None
    if d in allw:
        return allw[d]
    i = next(i for i, k in enumerate(ks) if k > d)
    a, b = ks[i - 1], ks[i]
    da = (date.fromisoformat(d) - date.fromisoformat(a)).days
    db = (date.fromisoformat(b) - date.fromisoformat(a)).days
    return allw[a] + (allw[b] - allw[a]) * da / db


KCAL_PER_KG = 7700


def day_balance(conn, d):
    """Comido − gastado de un día (kcal), sin pasar por day_state. Sin nada apuntado: 0 (se supone mantenimiento)."""
    es = day_entries(conn, d)
    if not es:
        return 0.0
    kcal = N.total([N.nutr(e["kcal"], e["protein_g"], e["carbs_g"], e["fat_g"], e["missing"]) for e in es])["kcal"]
    en = energy(conn, d, kcal)
    return 0.0 if kcal is None or en["total"] is None else kcal - en["total"]


def weight_estimates(conn, a, b):
    """Peso de cada día sin pesaje entre a y b (el peso de un día = al levantarse, en ayunas; depende de lo de hasta ayer).
    Desde el último pesaje se suma el balance de cada día (÷ 7.700). Si después hay otro pesaje, la diferencia con lo que
    decía el modelo se reparte entre los días, para que la curva encaje en los dos pesajes reales."""
    allw = weights_between(conn, "0000-01-01", "9999-12-31")
    ks = sorted(allw)
    out, bal = {}, {}

    def B(k):
        if k not in bal:
            bal[k] = day_balance(conn, k)
        return bal[k]
    d = a
    while d <= b:
        if d not in allw:
            p = next((k for k in reversed(ks) if k < d), None)
            if p is not None:
                f, k = allw[p], p
                while k < d:
                    f += B(k) / KCAL_PER_KG
                    k = shift(k, 1)
                n = next((k for k in ks if k > d), None)
                if n is not None:
                    fn, k = f, d
                    while k < n:
                        fn += B(k) / KCAL_PER_KG
                        k = shift(k, 1)
                    span = (parse_date(n) - parse_date(p)).days
                    f += (allw[n] - fn) * (parse_date(d) - parse_date(p)).days / span
                out[d] = round(f, 2)
        d = shift(d, 1)
    return out


def weight_next(conn, d, base_weight):
    """Previsto para mañana al levantarte: el peso de hoy (real o estimado) + (lo comido − el gasto previsto del día) ÷ 7.700.
    Mientras lo comido no llegue al objetivo, cuenta con que llegarás a él (por la mañana no sale «bajarás medio kilo»)."""
    if base_weight is None:
        return None
    es = day_entries(conn, d)
    kcal = N.total([N.nutr(e["kcal"], e["protein_g"], e["carbs_g"], e["fat_g"], e["missing"]) for e in es])["kcal"] or 0
    tg = target_for(conn, d) or {}
    if tg.get("kcal") and kcal < tg["kcal"]:
        kcal = tg["kcal"]
    base, _en, _p = projected_base(conn, d)
    if base is None:
        return None
    tef = float(settings(conn)["tef_pct"])
    return round(base_weight + (kcal - base - tef * kcal) / KCAL_PER_KG, 2)


def weight_series(conn, a, b):
    ws = weights_between(conn, shift(a, -6), b)
    allw = weights_between(conn, "0000-01-01", "9999-12-31")
    est = weight_estimates(conn, a, b)
    out = []
    d = a
    while d <= b:
        win = [v for k, v in ws.items() if shift(d, -6) <= k <= d]
        it = None if d in allw else est.get(d)
        out.append({"date": d, "weight_kg": ws.get(d), "interp": None if it is None else round(it, 2),
                    "avg7": round(sum(win) / len(win), 2) if win else None})
        d = shift(d, 1)
    return out


# ------------------------------------------------------ copias / exportación ---

def backup_dir(conn):
    """backups/ de la carpeta Salud; para BD de prueba, junto a esa BD."""
    path = os.path.abspath(conn.execute("PRAGMA database_list").fetchone()[2] or "")
    if path == os.path.abspath(DEFAULT_DB):
        return BACKUP_DIR
    return os.path.join(os.path.dirname(path), "backups")


def backup(conn, reason="manual", dest_dir=None):
    dest_dir = dest_dir or backup_dir(conn)
    os.makedirs(dest_dir, exist_ok=True)
    name = "salud_%s_%s.db" % (now_local().strftime("%Y%m%d-%H%M%S"), re.sub(r"[^a-z0-9]+", "-", reason.lower()))
    path = os.path.join(dest_dir, name)
    dst = sqlite3.connect(path)
    dst.execute("PRAGMA journal_mode=MEMORY")  # fichero nuevo: sin -journal residual
    with dst:
        conn.backup(dst)
    dst.close()
    _prune_backups(dest_dir)
    return path


def _prune_backups(dest_dir, keep=60):
    files = sorted(f for f in os.listdir(dest_dir) if f.startswith("salud_") and f.endswith(".db"))
    for f in files[:-keep]:
        try:
            os.remove(os.path.join(dest_dir, f))
        except OSError:
            pass  # en la carpeta montada de Cowork no se puede borrar: no es un error


def last_backup_age_hours(conn, dest_dir=None):
    dest_dir = dest_dir or backup_dir(conn)
    if not os.path.isdir(dest_dir):
        return None
    fs = [os.path.join(dest_dir, f) for f in os.listdir(dest_dir) if f.startswith("salud_") and f.endswith(".db")]
    if not fs:
        return None
    import time
    return (time.time() - max(os.path.getmtime(f) for f in fs)) / 3600


EXPORT_TABLES = ["foods", "portions", "recipe_items", "templates", "template_items", "days", "entries",
                 "activities", "closures", "targets", "settings", "events"]


def export_zip_bytes(conn):
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
        full = {}
        for t in EXPORT_TABLES:
            data = rows(conn.execute("SELECT * FROM %s" % t))
            if t == "settings":
                data = [r for r in data if r["key"] != "hevy_api_key"]
            full[t] = data
            s = io.StringIO()
            if data:
                w = csv.DictWriter(s, fieldnames=list(data[0].keys()))
                w.writeheader()
                w.writerows(data)
            z.writestr("csv/%s.csv" % t, "﻿" + s.getvalue())
        full["_meta"] = {"exported_at": ts(), "rev": rev(conn)}
        z.writestr("salud_completo.json", json.dumps(full, ensure_ascii=False, indent=1))
    return buf.getvalue()


def export_to_folder(conn, dest_dir=None):
    dest_dir = dest_dir or EXPORT_DIR
    os.makedirs(dest_dir, exist_ok=True)
    path = os.path.join(dest_dir, "salud_export_%s.zip" % now_local().strftime("%Y%m%d-%H%M%S"))
    with open(path, "wb") as f:
        f.write(export_zip_bytes(conn))
    return path


def events(conn, d=None, limit=100):
    if d:
        return rows(conn.execute("SELECT * FROM events WHERE date=? ORDER BY id DESC LIMIT ?", (d, limit)))
    return rows(conn.execute("SELECT * FROM events ORDER BY id DESC LIMIT ?", (limit,)))


# ------------------------------------------------- pasos automáticos (Health Connect / Salud de Apple)
def _local_dt(iso):
    """Instante ISO-8601 (con zona) → fecha y hora en Madrid."""
    from datetime import datetime as _dt
    from zoneinfo import ZoneInfo
    x = _dt.fromisoformat(str(iso).replace("Z", "+00:00"))
    if x.tzinfo is None:
        return x
    return x.astimezone(ZoneInfo("Europe/Madrid")).replace(tzinfo=None)


def ingest_health(conn, payload, source="health"):
    """Recibe el JSON de la app «HC Webhook» / «Health Webhook»: guarda los tramos de pasos (sustituye el mismo
    tramo si llega otra vez) y recalcula los pasos de los días afectados que sigan abiertos."""
    if not isinstance(payload, dict):
        raise ValidationError("JSON no válido")
    tot = payload.get("steps", payload.get("pasos"))
    if isinstance(tot, (int, float, str)) and not isinstance(tot, bool):
        if "pasos" in (get_setting(conn, "movil_off") or "").split(","):
            return {"ok": True, "ignorado": "pasos desconectados"}
        return _ingest_total(conn, payload, tot, source)
    off = set((get_setting(conn, "movil_off") or "").split(","))
    body = None if "bascula" in off else _ingest_body(conn, payload, source)
    ses = 0 if "entreno" in off else _ingest_sessions(conn, payload)
    recs = [] if "pasos" in off else (payload.get("steps") or [])
    days, n = set(), 0
    ev = {"steps": len(recs), "app": payload.get("app_version")}
    with tx(conn, "health_sync", source, payload=ev):
        met = {} if "reloj" in off else ingest_metrics(conn, payload, off)
        borr = ingest_deleted(conn, payload)
        for r in recs:
            try:
                start, end, cnt = _local_dt(r["start_time"]), _local_dt(r.get("end_time") or r["start_time"]), int(r["count"])
            except (KeyError, ValueError, TypeError):
                continue
            if cnt < 0 or cnt > 200000:
                continue
            key = start.strftime("%Y-%m-%dT%H:%M:%S")
            if (end - start).total_seconds() <= 3 * 3600:
                # llegan tramos cortos (15–60 min): fuera los totales del día que hubiera (resolución «diaria») para no sumar dos veces
                conn.execute("DELETE FROM step_buckets WHERE substr(start,1,10)=? AND start<>? AND "
                             "(julianday(end)-julianday(start))*24 > 3", (key[:10], key))
            org = str(r.get("origin") or ((r.get("metadata") or {}).get("data_origin")) or "")[:60]
            prio = 2 if r.get("phone") else 1  # con los mismos pasos en una hora, gana el reloj (si no, el que más tenga)
            conn.execute("INSERT INTO step_buckets(start, end, steps, received_at, origin, prio) VALUES(?,?,?,?,?,?) "
                         "ON CONFLICT(start, origin) DO UPDATE SET end=excluded.end, steps=excluded.steps, received_at=excluded.received_at, prio=excluded.prio",
                         (key, end.strftime("%Y-%m-%dT%H:%M:%S"), cnt, ts(), org, prio))
            days.add(key[:10])
            n += 1
        out = []
        for d in sorted(days):
            tot = conn.execute("SELECT SUM(steps) FROM steps_v WHERE substr(start,1,10)=?", (d,)).fetchone()[0] or 0
            st = conn.execute("SELECT status FROM days WHERE date=?", (d,)).fetchone()
            if st and st["status"] == "cerrado":
                out.append({"fecha": d, "pasos": int(tot), "guardado": False, "motivo": "día cerrado"})
                continue
            _ensure_day(conn, d)
            conn.execute("UPDATE days SET steps=?, steps_auto=1, updated_at=? WHERE date=?", (int(tot), ts(), d))
            out.append({"fecha": d, "pasos": int(tot), "guardado": True})
        # Para Actividad: qué trajo cada envío
        ev["dias"] = [{"fecha": x["fecha"], "pasos": x["pasos"]} for x in out]
        nb = [{"fecha": x["fecha"], "hora": x["hora"], "peso": x.get("weight_kg"), "grasa": x.get("fat_pct")} for x in (body or []) if x.get("nuevo")]
        if nb:
            ev["bascula"] = nb
        if ses:
            ev["sesiones"] = ses
        if met:
            ev["metricas"] = met
        if borr:
            ev["borrados"] = borr
    return {"ok": True, "tramos": n, "dias": out, "bascula": body, "sesiones": ses, "metricas": met, "borrados": borr}


# Métricas del reloj y del móvil (Health Connect / Apple Salud): se guardan tal como llegan, una fila por registro
# (se sustituye si vuelve a llegar el mismo). value = el dato principal; vmin/vmax si viene como agregado.
METRIC_KEYS = {
    "heart_rate": ("fc", ("avg", "bpm")), "resting_heart_rate": ("fc_reposo", ("bpm", "avg")),
    "heart_rate_variability": ("hrv", ("rmssd", "heart_rate_variability_millis", "sdnn", "avg", "value")),
    "oxygen_saturation": ("spo2", ("percentage", "avg")), "respiratory_rate": ("resp", ("rate", "avg")),
    "distance": ("distancia", ("meters",)), "active_calories": ("kcal_activas", ("calories", "kcal")),
    "total_calories": ("kcal_totales", ("calories", "kcal")), "basal_metabolic_rate": ("bmr", ("kcal_per_day", "calories", "watts")),
    "vo2_max": ("vo2max", ("vo2_max", "vo2", "value")), "sleep": ("sueno", ("duration_seconds", "duration_minutes")),
    "sleep_sessions": ("sueno", ("duration_seconds", "duration_minutes")), "floors_climbed": ("pisos", ("floors",)),
    "body_temperature": ("temperatura", ("temperature", "celsius")), "skin_temperature": ("temp_piel", ("delta", "temperature")),
    "basal_body_temperature": ("temp_basal", ("temperature", "celsius")), "hydration": ("agua", ("liters", "volume")),
    "blood_pressure": ("tension", ("systolic",)), "blood_glucose": ("glucosa", ("mmol", "level")),
    "menstruation_flow": ("regla", ("flow",)), "menstruation_period": ("regla", ("flow",)),
}
_METRIC_SKIP = {"deleted", "steps", "pasos", "exercise", "exercise_sessions", "weight", "body_fat", "lean_body_mass", "bone_mass", "height",
                "body_water_mass", "bmi", "body_mass_index"}


# Qué interruptor de Conexiones apaga cada métrica
METRIC_GROUP = {"fc": "fc", "sueno": "sueno", "hrv": "hrv", "spo2": "spo2", "resp": "spo2", "fc_reposo": "fc_reposo", "kcal_totales": "kcal", "kcal_activas": "kcal"}
MOVIL_OFF_KEYS = ("pasos", "bascula", "entreno", "reloj") + tuple(sorted(set(METRIC_GROUP.values())))


def ingest_deleted(conn, payload):
    """Registros que la app del reloj ha borrado de Health Connect (HC Webhook los manda en «deleted»: [{type, id}]).
    Pasa p. ej. cuando Zepp corrige una noche: borra la vieja y escribe otra con otro id. Se quitan aquí también.
    Las sesiones de ejercicio solo si no están unidas a un entreno. Devuelve cuántos se quitaron."""
    n = 0
    for x in payload.get("deleted") or []:
        if not isinstance(x, dict) or not x.get("id"):
            continue
        t, i = str(x.get("type") or ""), str(x["id"])
        if t in ("exercise", "exercise_sessions", "exercise_session"):
            n += conn.execute("DELETE FROM hc_sessions WHERE ext_id=? AND workout_id IS NULL", (i,)).rowcount
            continue
        kind = METRIC_KEYS.get(t, (t[:30], ()))[0]
        n += conn.execute("DELETE FROM metric_samples WHERE kind=? AND (key=? OR key LIKE ?)", (kind, "%s|%s" % (kind, i), "%s|%s|%%" % (kind, i))).rowcount
    return n


def ingest_metrics(conn, payload, off=()):
    """Guarda las métricas que traiga el envío (las conocidas y cualquier otra lista con fecha), menos las apagadas. Devuelve {tipo: n}."""
    got = {}
    for k, recs in payload.items():
        if k in _METRIC_SKIP or not isinstance(recs, list) or not recs or not isinstance(recs[0], dict):
            continue
        kind, fields = METRIC_KEYS.get(k, (k[:30], ()))
        if METRIC_GROUP.get(kind) in off:
            continue
        n = 0
        # Con «resolución completa» llegan varias muestras del mismo registro (mismo id): cada una con su hora
        ids = {}
        for r in recs:
            i_ = (r.get("metadata") or {}).get("id")
            if i_:
                ids[i_] = ids.get(i_, 0) + 1
        for r in recs:
            t0 = r.get("time") or r.get("start_time") or r.get("session_start_time")
            if not t0 and r.get("session_end_time") and isinstance(r.get("duration_seconds"), (int, float)):
                from datetime import datetime as _d2, timedelta as _t2
                t0 = (_d2.fromisoformat(str(r["session_end_time"]).replace("Z", "+00:00")) - _t2(seconds=r["duration_seconds"])).isoformat()
            if not t0:
                continue
            try:
                a = _local_dt(t0)
                b = _local_dt(r.get("end_time") or r.get("session_end_time")) if (r.get("end_time") or r.get("session_end_time")) else None
            except (ValueError, TypeError):
                continue
            val = None
            for f in fields + tuple(x for x in r if x not in fields):
                v = r.get(f)
                if isinstance(v, (int, float)) and not isinstance(v, bool):
                    val = float(v)
                    break
            if kind == "sueno" and val is None and b:
                val = (b - a).total_seconds()
            meta = r.get("metadata") or {}
            org = str(r.get("origin") or meta.get("data_origin") or "")[:60]
            extra = {x: y for x, y in r.items() if x not in ("time", "start_time", "end_time", "metadata", "avg", "min", "max", "origin") + fields}
            extra = {x: y for x, y in extra.items() if not (isinstance(y, (int, float)) and y == val)}
            sa = a.strftime("%Y-%m-%dT%H:%M:%S")
            mid = meta.get("id")
            key = "%s|%s" % (kind, ("%s|%s" % (mid, sa) if ids.get(mid, 0) > 1 else mid) if mid else "%s|%s" % (sa, org))
            conn.execute("INSERT INTO metric_samples(key, kind, start, end, value, vmin, vmax, origin, data, received_at) VALUES(?,?,?,?,?,?,?,?,?,?) "
                         "ON CONFLICT(key) DO UPDATE SET start=excluded.start, end=excluded.end, value=excluded.value, vmin=excluded.vmin, "
                         "vmax=excluded.vmax, data=excluded.data, received_at=excluded.received_at",
                         (key, kind, sa, b.strftime("%Y-%m-%dT%H:%M:%S") if b else None, val,
                          r.get("min") if isinstance(r.get("min"), (int, float)) else None,
                          r.get("max") if isinstance(r.get("max"), (int, float)) else None, org or None,
                          json.dumps(extra, ensure_ascii=False, default=str)[:20000] if extra else None, ts()))
            n += 1
        if n:
            got[kind] = got.get(kind, 0) + n
    return got


# Sesiones de ejercicio de Health Connect (Hevy, el reloj…): solo inicio, fin y tipo. Sirven para saber si ese día
# ha entrenado y pedirle el entreno al cerrar; el gasto lo pone el entreno cuando llega (las kcal del móvil se ignoran).
HC_TYPES = [(r"WALK", "caminata"), (r"RUN|TREADMILL", "carrera"), (r"BIK|CYCL", "bici"), (r"CALISTHEN", "calistenia"),
            (r"STRENGTH|WEIGHT|LIFT", "fuerza"), (r"HIGH_INTENSITY|HIIT|CROSS|BOOT", "hiit"), (r"SWIM", "natación"),
            (r"YOGA|PILATES|STRETCH", "yoga")]


# Health Connect manda el tipo como número (ExerciseSessionRecord.EXERCISE_TYPE_*)
HC_NUM = {"8": "BIKING", "9": "BIKING", "13": "CALISTHENICS", "25": "ELLIPTICAL", "36": "HIGH_INTENSITY", "37": "HIKING", "48": "PILATES",
          "53": "ROWING", "54": "ROWING", "56": "RUNNING", "57": "RUNNING", "68": "STAIR", "70": "STRENGTH", "73": "SWIM", "74": "SWIM",
          "79": "WALKING", "81": "WEIGHTLIFTING", "83": "YOGA"}


def _hc_type(t):
    u = str(t or "").strip().upper()
    u = HC_NUM.get(u, u)
    for rx, lab in HC_TYPES:
        if re.search(rx, u):
            return lab
    return "entreno"


def _ingest_sessions(conn, payload):
    n = 0
    for r in payload.get("exercise") or payload.get("exercise_sessions") or []:
        try:
            a, b = _local_dt(r["start_time"]), _local_dt(r.get("end_time") or r["start_time"])
        except (KeyError, ValueError, TypeError):
            continue
        dur = r.get("duration_seconds")
        dur = int(dur) if isinstance(dur, (int, float)) else int((b - a).total_seconds())
        if dur < 120:  # menos de 2 minutos: ruido
            continue
        meta = r.get("metadata") or {}
        origin = (meta.get("data_origin") or "")[:60] or None
        extra = {k: v for k, v in r.items() if k not in ("metadata", "start_time", "end_time", "type", "title", "duration_seconds")}
        # Si vuelve a llegar (editada en su app), se actualizan sus datos; lo que se decidió (descartada, asociada) se mantiene
        conn.execute("INSERT INTO hc_sessions(start, end, type, duration_s, received_at, title, origin, ext_id, data) VALUES(?,?,?,?,?,?,?,?,?) "
                     "ON CONFLICT(start) DO UPDATE SET end=excluded.end, type=excluded.type, duration_s=excluded.duration_s, "
                     "received_at=excluded.received_at, title=excluded.title, origin=excluded.origin, ext_id=excluded.ext_id, data=excluded.data",
                     (a.strftime("%Y-%m-%dT%H:%M:%S"), b.strftime("%Y-%m-%dT%H:%M:%S"), str(r.get("type") or ""), dur, ts(),
                      (str(r.get("title") or "").strip()[:80] or None), origin, meta.get("id"),
                      json.dumps(extra, ensure_ascii=False, default=str) if extra else None))
        n += 1
    return n


def _neat_hint(conn, d, en):
    from . import watch as W
    try:
        return W.neat_hint(conn, d, en)
    except Exception:
        return None


def _sleep_brief(conn, d):
    from . import watch as W
    try:
        n = W.sleep_night(conn, d)
    except Exception:
        return None
    return {"dormido_min": n["dormido_min"], "puntos": n["puntos"], "inicio": n["inicio"], "fin": n["fin"],
            "siesta_min": sum(x["minutos"] for x in n["siestas"]) or None} if n else None


def hc_sessions(conn, d):
    """Entrenos detectados del móvil ese día (ver watch.detected), con «registrada» si ya está resuelto."""
    from . import watch as W
    out = []
    for g in W.detected(conn, _date(d)):
        for x in g["sesiones"]:
            out.append({"id": x["id"], "inicio": x["inicio"], "fin": x["fin"], "minutos": x["minutos"], "tipo": x["tipo"], "titulo": g["titulo"],
                        "app": x["app"] if x["app"] == "Hevy" else None, "registrada": g["estado"] != "pendiente", "grupo": g["id"],
                        "estado": g["estado"], "origen": g["origen"]})
    return out


def pending_sessions(conn, days=4):
    """Entrenos que el móvil ha detectado en los últimos días (abiertos) y que aún no se han resuelto: uno por entreno."""
    from . import watch as W
    return [dict(g, registrada=False) for g in W.pending(conn, days)]


# Báscula por Health Connect: tipo del envío → (campo de body_metrics, clave del valor, conversión)
_BODY_HC = {"weight": ("weight_kg", "kilograms", 1), "body_fat": ("fat_pct", "percentage", 1), "lean_body_mass": ("lean_kg", "kilograms", 1),
            "bone_mass": ("bone_kg", "kilograms", 1), "body_water_mass": ("water_kg", "kilograms", 1),
            "basal_metabolic_rate": ("bmr_kcal", "watts", 86400 / 4184), "bmi": ("bmi", "value", 1)}


def _ingest_body(conn, payload, source):
    """Junta las medidas de la báscula por momento (fecha y hora) y las guarda como un pesaje; no duplica
    uno ya apuntado (misma hora, o mismo día con el mismo peso, p. ej. desde una captura)."""
    from . import training as T
    by = {}
    for typ, (field, key, k) in _BODY_HC.items():
        for r in payload.get(typ) or []:
            try:
                dt = _local_dt(r["time"])
                v = round(float(r[key]) * k, 2)
            except (KeyError, ValueError, TypeError):
                continue
            by.setdefault(dt.strftime("%Y-%m-%d %H:%M"), {})[field] = v
    out = []
    for when, vals in sorted(by.items()):
        d, t = when[:10], when[11:]
        # lo que se puede deducir: kg de grasa, % de agua y de hueso
        w = vals.get("weight_kg")
        if w:
            if vals.get("fat_pct") is not None:
                vals.setdefault("fat_kg", round(w * vals["fat_pct"] / 100, 2))
            if vals.get("water_kg") is not None:
                vals.setdefault("water_pct", round(100 * vals["water_kg"] / w, 1))
            if vals.get("bone_kg") is not None:
                vals.setdefault("bone_pct", round(100 * vals["bone_kg"] / w, 1))
        for f in ("fat_pct", "bmi"):
            if vals.get(f) is not None:
                vals[f] = round(vals[f], 2)
        # uno borrado a mano no vuelve (si el móvil lo reenvía, se ignora)
        if conn.execute("SELECT 1 FROM body_metrics WHERE date=? AND time=? AND source='movil' AND deleted_at IS NOT NULL", (d, t)).fetchone():
            out.append({"fecha": d, "hora": t, "nuevo": False, "motivo": "borrado"})
            continue
        # Repetido: mismo momento; o el mismo pesaje apuntado antes desde una captura (otra fuente, mismo peso).
        # Dos pesajes del móvil con el mismo peso a horas distintas son pesajes distintos (te pesas varias veces seguidas).
        same = conn.execute("SELECT * FROM body_metrics WHERE date=? AND deleted_at IS NULL AND (time=? OR (source<>'movil' AND weight_kg IS NOT NULL AND ABS(weight_kg-?)<0.06))",
                            (d, t, vals.get("weight_kg", -99))).fetchone()
        if same:
            new = {f: v for f, v in vals.items() if same[f] is None}
            if new:
                conn.execute("UPDATE body_metrics SET %s WHERE id=?" % ",".join(f + "=?" for f in new), list(new.values()) + [same["id"]])
            out.append({"fecha": d, "hora": t, "nuevo": False})
            continue
        if "weight_kg" not in vals and "fat_pct" not in vals:
            continue
        try:
            # El peso del día es el primero al levantarse (antes de las 15:00): los siguientes del día y los de la tarde
            # se guardan, pero no cuentan para la tendencia (más tarde se pesa más: comida, agua…)
            morning = "04:00" <= t < "15:00"
            T.add_body(conn, dict(vals, date=d, time=t, source="movil", set_day_weight=morning), source)
            out.append({"fecha": d, "hora": t, "nuevo": True, "peso_del_dia": morning, **vals})
        except (ValidationError, ClosedDayError):
            continue
    return out


def _ingest_total(conn, payload, tot, source):
    """Formato sencillo (p. ej. un Atajo de iPhone): {"steps": total del día, "date": "AAAA-MM-DD" opcional (hoy)}.
    Sustituye los pasos del día; los tramos por horas de ese día se quitan para no sumar dos veces."""
    try:
        n = int(round(float(str(tot).replace(",", ".").strip())))
    except ValueError:
        raise ValidationError("Pasos no válidos: %s" % tot)
    if n < 0 or n > 200000:
        raise ValidationError("Pasos fuera de rango: %s" % n)
    d = _date(str(payload.get("date") or payload.get("fecha") or "")[:10] or None)
    with tx(conn, "health_sync", source, d, payload={"total": n}):
        st = conn.execute("SELECT status FROM days WHERE date=?", (d,)).fetchone()
        if st and st["status"] == "cerrado":
            return {"ok": True, "dias": [{"fecha": d, "pasos": n, "guardado": False, "motivo": "día cerrado"}]}
        conn.execute("DELETE FROM step_buckets WHERE substr(start,1,10)=?", (d,))
        _ensure_day(conn, d)
        conn.execute("UPDATE days SET steps=?, steps_auto=1, updated_at=? WHERE date=?", (n, ts(), d))
    return {"ok": True, "dias": [{"fecha": d, "pasos": n, "guardado": True}]}


def steps_compare(conn, d, periodo=7, hour=None):
    """El periodo en curso (semana desde el lunes, mes, trimestre o año natural) hasta d frente al anterior en el mismo
    punto: los mismos días transcurridos y, si d es hoy, el día de hoy y el del periodo anterior solo hasta la misma hora."""
    from datetime import date as _dd, timedelta as _td
    dd = _dd.fromisoformat(_date(d))
    def add_months(x, n):
        m = x.month - 1 + n; y = x.year + m // 12; m = m % 12 + 1
        import calendar
        return x.replace(year=y, month=m, day=min(x.day, calendar.monthrange(y, m)[1]))
    if isinstance(periodo, str) and not periodo.isdigit():
        if periodo == "todo":
            return None
        periodo = {"semana": 7, "mes": 31, "año": 365}.get(periodo, 31)
    periodo = int(periodo)
    if periodo <= 7:
        kind, a = "semana", dd - _td(days=dd.weekday()); prev_a = a - _td(days=7)
    elif periodo <= 31:
        kind, a = "mes", dd.replace(day=1); prev_a = add_months(a, -1)
    elif periodo <= 92:
        kind, a = "trimestre", dd.replace(month=(dd.month - 1) // 3 * 3 + 1, day=1); prev_a = add_months(a, -3)
    else:
        kind, a = "año", dd.replace(month=1, day=1); prev_a = a.replace(year=a.year - 1)
    n = (dd - a).days  # días completos antes de d dentro del periodo
    def day_steps(x):
        r = conn.execute("SELECT steps FROM days WHERE date=?", (x.isoformat(),)).fetchone()
        return (r[0] or 0) if r else 0
    def partial(x):
        if hour is None:
            return day_steps(x)
        hs = steps_hours(conn, x.isoformat())
        if hs:
            return sum(hs[: hour + 1])
        return round(day_steps(x) * (hour + 1) / 24)
    cur = sum(day_steps(a + _td(days=i)) for i in range(n)) + partial(dd)
    pend = prev_a + _td(days=n)
    # el periodo anterior puede ser más corto (febrero): no se pasa de su final
    prev_end = a - _td(days=1)
    if pend > prev_end:
        prev = sum(day_steps(prev_a + _td(days=i)) for i in range((prev_end - prev_a).days + 1))
    else:
        prev = sum(day_steps(prev_a + _td(days=i)) for i in range(n)) + partial(pend)
    hay = conn.execute("SELECT 1 FROM days WHERE date BETWEEN ? AND ? AND steps IS NOT NULL LIMIT 1", (prev_a.isoformat(), min(pend, prev_end).isoformat())).fetchone()
    return {"periodo": kind, "desde": a.isoformat(), "anterior_desde": prev_a.isoformat(), "hasta_hora": hour, "actual": cur, "anterior": prev if hay else None}


def steps_stats(conn, d=None, periodo=None):
    """Para la ficha de pasos: por horas del día, la media por horas de los 7 días anteriores con datos,
    los totales de los últimos 30 días y cuándo llegó el último envío del móvil."""
    d = _date(d)
    prev = [r[0] for r in conn.execute("SELECT DISTINCT substr(start,1,10) FROM step_buckets WHERE substr(start,1,10)<? "
                                       "ORDER BY 1 DESC LIMIT 7", (d,))]
    avg = None
    if prev:
        tot = [0] * 24
        for p in prev:
            for i, v in enumerate(steps_hours(conn, p) or [0] * 24):
                tot[i] += v
        avg = [round(v / len(prev)) for v in tot]
    since = shift(d, -400)
    days = [{"date": r["date"], "steps": r["steps"]} for r in conn.execute(
        "SELECT date, steps FROM days WHERE date BETWEEN ? AND ? AND steps IS NOT NULL ORDER BY date", (since, d))]
    last = conn.execute("SELECT MAX(received_at) FROM step_buckets").fetchone()[0]
    bh = conn.execute("SELECT substr(start,1,13) AS h, SUM(steps) AS n FROM steps_v WHERE (julianday(end)-julianday(start))*24 <= 1.01 "
                      "GROUP BY 1 ORDER BY n DESC LIMIT 1").fetchone()
    try:
        goal = int(float(settings(conn).get("objetivo_pasos") or 8000))
    except ValueError:
        goal = 8000
    from .db import now_local
    hour = now_local().hour if d == today() else None
    return {"date": d, "hours": steps_hours(conn, d), "avg_hours": avg, "avg_days": len(prev), "days": days, "last_received": last,
            "comparativa": steps_compare(conn, d, periodo or 7, hour),
            "goal": goal, "best_hour": {"date": bh["h"][:10], "hour": int(bh["h"][11:13]), "steps": bh["n"]} if bh and bh["n"] else None}


def steps_hours(conn, d):
    rows_ = conn.execute("SELECT start, end, steps FROM steps_v WHERE substr(start,1,10)=?", (d,)).fetchall()
    if not rows_:
        return None
    hrs = [0.0] * 24
    for r in rows_:
        h0, h1 = int(r["start"][11:13]), int((r["end"] or r["start"])[11:13])
        if h1 <= h0:
            hrs[h0] += r["steps"]
            continue
        # un tramo largo (p. ej. el total del día) se reparte por igual entre sus horas
        for h in range(h0, h1 + 1):
            hrs[h] += r["steps"] / (h1 - h0 + 1)
    return [round(x) for x in hrs]
