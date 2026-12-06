"""Ciclo menstrual: lo que se apunta cada día (sangrado, síntomas, ánimo…), la regla prevista y los días fértiles, la
píldora (pauta, día del blíster, tomada) y lo que aporta al resto de Salud (el peso de los días antes de la regla no
cuenta para calibrar el gasto).

Tres modos (ajuste `ciclo_metodo`):
- «ninguno»: con la media de tus últimos ciclos se prevé la próxima regla (como rango) y los días fértiles estimados.
  Avisa si los ciclos son irregulares. No sirve como anticonceptivo.
- «pildora»: la pauta (21+7, 24+4, 28 seguida) y el primer día del blíster. Sin ovulación, así que sin días fértiles;
  el sangrado se espera en los días de descanso. La píldora se guarda como el suplemento «Píldora anticonceptiva»
  (marcarla tomada es apuntarla), pero solo se ve y se configura aquí.
- «otro» (DIU, implante, anillo…): solo sangrado y síntomas, sin predicciones de fértiles.

Por defecto está activado en las mujeres (sexo M) y se puede quitar en Ajustes.
"""
from __future__ import annotations

import json
import re
from datetime import date, timedelta

from .db import ValidationError, rows, tx, ts

FLOWS = ("nada", "manchado", "ligero", "medio", "abundante")
BLEED = ("ligero", "medio", "abundante")          # cuenta como regla (el manchado no empieza un ciclo)
SYMPTOMS = ("dolor", "hinchazon", "cabeza", "cansancio", "antojos", "acne", "pecho")
SYMPTOM_LABEL = {"dolor": "Dolor", "hinchazon": "Hinchazón", "cabeza": "Dolor de cabeza", "cansancio": "Cansancio", "antojos": "Antojos",
                 "acne": "Acné", "pecho": "Sensibilidad en el pecho"}
MOODS = ("bien", "irritable", "triste", "ansiosa")
SEX = ("no", "protegida", "sin_proteccion")
TESTS = ("ovulacion_pos", "ovulacion_neg", "embarazo_pos", "embarazo_neg")
METODOS = ("ninguno", "pildora", "otro")
PAUTAS = {"21+7": (21, 7), "24+4": (24, 4), "28+0": (28, 0)}
# Ajustes del ciclo (en la tabla de ajustes) y su valor por defecto
SETTINGS = {"ciclo_on": "", "ciclo_metodo": "ninguno", "ciclo_aviso_pildora": "1", "ciclo_aviso_regla": "1",
            "ciclo_aviso_retraso": "1", "ciclo_relaciones": "1"}
DEF_CYCLE, DEF_PERIOD = 28, 5
_pill_re = re.compile(r"p[ií]ldora", re.I)


def _d(s):
    return date.fromisoformat(str(s)[:10])


def _iso(x):
    return x.isoformat()


def _today():
    from .core import today
    return today()


def cfg(conn):
    from .core import get_setting
    out = {k: get_setting(conn, k, v) for k, v in SETTINGS.items()}
    if get_setting(conn, "ciclo_metodo") is None:  # sin elegir aún: si ya tiene la píldora como suplemento, es «píldora»
        out["ciclo_metodo"] = "pildora" if pill(conn) else "ninguno"
    sexo = (get_setting(conn, "sexo") or "").upper()[:1]
    out["sexo"] = sexo
    out["activo"] = out["ciclo_on"] == "1" or (out["ciclo_on"] == "" and sexo == "M")
    if out["ciclo_metodo"] not in METODOS:
        out["ciclo_metodo"] = "ninguno"
    return out


def pill(conn, any_state=False):
    """La píldora (suplemento «Píldora anticonceptiva»): la primera que no esté borrada."""
    for r in rows(conn.execute("SELECT * FROM foods WHERE deleted=0 AND (supp_key='pildora' OR name LIKE '%ldora%') ORDER BY hidden, id")):
        if _pill_re.search(r["name"] or "") or r.get("supp_key") == "pildora":
            if any_state or not r["hidden"]:
                return r
    return None


def pill_state(p, d):
    """Día del blíster en `d`: {'dia', 'de', 'descanso', 'inicio' (de este blíster), 'descanso_desde', 'siguiente'}."""
    if not p or not p.get("supp_cycle_start"):
        return None
    m = re.match(r"^(\d+)\+(\d+)$", p.get("supp_cycle") or "") or re.match(r"^(\d+)\+(\d+)$", "28+0")
    on, off = int(m.group(1)), int(m.group(2))
    L = on + off
    k = (_d(d) - _d(p["supp_cycle_start"])).days
    if k < 0:
        return {"antes": True, "empieza": p["supp_cycle_start"], "on": on, "off": off}
    m_ = k % L
    start = _d(d) - timedelta(days=m_)
    return {"dia": m_ + 1, "on": on, "off": off, "descanso": m_ >= on, "inicio": _iso(start),
            "descanso_desde": _iso(start + timedelta(days=on)) if off else None,
            "descanso_hasta": _iso(start + timedelta(days=L - 1)) if off else None,
            "siguiente": _iso(start + timedelta(days=L)), "pauta": "%d+%d" % (on, off)}


# ------------------------------------------------------------------ lo apuntado ---

def days(conn, a=None, b=None):
    """Lo apuntado de cada día {fecha: {...}} más la regla que llega de Apple Salud (si ese día no se apuntó a mano)."""
    q, args = "SELECT * FROM cycle_days", []
    if a:
        q += " WHERE date>=? AND date<=?"
        args = [a, b or "9999-12-31"]
    out = {}
    for r in rows(conn.execute(q, args)):
        out[r["date"]] = {"flow": r["flow"], "symptoms": json.loads(r["symptoms"] or "[]"), "mood": r["mood"], "sex": r["sex"],
                          "test": r["test"], "note": r["note"]}
    # Apple Salud (Conduit): «Menstruación» con su flujo (1 sin especificar, 2 ligero, 3 medio, 4 abundante, 5 nada)
    hk = {1: "medio", 2: "ligero", 3: "medio", 4: "abundante", 5: "nada"}
    for r in conn.execute("SELECT substr(start,1,10) AS d, MAX(value) AS v FROM metric_samples WHERE kind='regla' AND value IS NOT NULL"
                          + (" AND start>=? AND start<=?" if a else "") + " GROUP BY d", ([a, (b or "9999-12-31") + "T23:59:59"] if a else [])):
        f = hk.get(int(r["v"])) if r["v"] is not None else None
        if f and r["d"] not in out:
            out[r["d"]] = {"flow": f, "symptoms": [], "mood": None, "sex": None, "test": None, "note": None, "salud": True}
    return out


def set_day(conn, d, data, source="web"):
    from .core import _date
    d = _date(d)
    if d > _today():
        raise ValidationError("No se puede apuntar un día que aún no ha llegado")
    flow = data.get("flow") or None
    if flow is not None and flow not in FLOWS:
        raise ValidationError("Sangrado: %s" % ", ".join(FLOWS))
    sy = [s for s in (data.get("symptoms") or []) if s in SYMPTOMS]
    mood = data.get("mood") or None
    if mood is not None and mood not in MOODS:
        raise ValidationError("Ánimo: %s" % ", ".join(MOODS))
    sex = data.get("sex") or None
    if sex is not None and sex not in SEX:
        raise ValidationError("Relaciones: %s" % ", ".join(SEX))
    test = data.get("test") or None
    if test is not None and test not in TESTS:
        raise ValidationError("Prueba: %s" % ", ".join(TESTS))
    note = (data.get("note") or "").strip()[:500] or None
    with tx(conn, "ciclo_dia", source, d, payload=data):
        if not (flow or sy or mood or sex or test or note):
            conn.execute("DELETE FROM cycle_days WHERE date=?", (d,))
        else:
            conn.execute("INSERT INTO cycle_days(date, flow, symptoms, mood, sex, test, note, updated_at) VALUES(?,?,?,?,?,?,?,?) "
                         "ON CONFLICT(date) DO UPDATE SET flow=excluded.flow, symptoms=excluded.symptoms, mood=excluded.mood, sex=excluded.sex, "
                         "test=excluded.test, note=excluded.note, updated_at=excluded.updated_at",
                         (d, flow, json.dumps(sy), mood, sex, test, note, ts()))
    return days(conn, d, d).get(d)


def set_period(conn, start, n_days=None, source="web"):
    """«Apuntar regla»: desde `start`, `n_days` días (por defecto tu duración media) con sangrado medio, salvo los ya apuntados."""
    from .core import _date
    start = _date(start)
    n = int(n_days or round(stats(conn)["regla_media"] or DEF_PERIOD))
    n = max(1, min(10, n))
    have = days(conn, start, _iso(_d(start) + timedelta(days=n)))
    with tx(conn, "ciclo_regla", source, start, payload={"inicio": start, "dias": n}):
        for i in range(n):
            d = _iso(_d(start) + timedelta(days=i))
            if d > _today():
                break
            if d in have and have[d].get("flow") and not have[d].get("salud"):
                continue
            fl = "medio" if i < max(2, n - 2) else "ligero"
            conn.execute("INSERT INTO cycle_days(date, flow, symptoms, updated_at) VALUES(?,?,?,?) "
                         "ON CONFLICT(date) DO UPDATE SET flow=excluded.flow, updated_at=excluded.updated_at", (d, fl, "[]", ts()))
    return {"inicio": start, "dias": n}


# ------------------------------------------------------------------ ciclos y predicción ---

def periods(conn, dd=None):
    """Reglas: [(inicio, fin)] con días de sangrado (ligero o más) seguidos o con 1 día sin apuntar entre medias."""
    dd = dd if dd is not None else days(conn)
    ds = sorted(d for d, x in dd.items() if x.get("flow") in BLEED)
    out = []
    for d in ds:
        if out and (_d(d) - _d(out[-1][1])).days <= 2:
            out[-1][1] = d
        else:
            out.append([d, d])
    return [tuple(x) for x in out]


def stats(conn, dd=None):
    """Duración media del ciclo y de la regla (los últimos 6 ciclos), su variación y si son irregulares."""
    ps = periods(conn, dd)
    lens = [(_d(b[0]) - _d(a[0])).days for a, b in zip(ps, ps[1:])]
    lens = [x for x in lens if 15 <= x <= 60][-6:]
    plen = [(_d(b) - _d(a)).days + 1 for a, b in ps][-6:]
    media = sum(lens) / len(lens) if lens else None
    sd = (sum((x - media) ** 2 for x in lens) / len(lens)) ** 0.5 if len(lens) >= 2 else None
    irregular = len(lens) >= 3 and (max(lens) - min(lens) > 7 or min(lens) < 21 or max(lens) > 35)
    return {"ciclos": len(lens), "media": round(media, 1) if media else None, "min": min(lens) if lens else None, "max": max(lens) if lens else None,
            "variacion": round(sd, 1) if sd is not None else None, "regla_media": round(sum(plen) / len(plen), 1) if plen else None,
            "irregular": irregular, "reglas": len(ps), "lista": [{"inicio": a, "fin": b} for a, b in ps[-12:]],
            "duraciones": lens}


def predict(conn, t=None, dd=None):
    """Próxima regla (rango), ovulación y días fértiles estimados, fase de hoy y retraso. Sin regla apuntada: None."""
    t = t or _today()
    dd = dd if dd is not None else days(conn)
    ps = [p for p in periods(conn, dd) if p[0] <= t]
    if not ps:
        return None
    st = stats(conn, dd)
    L = st["media"] or DEF_CYCLE
    spread = 3 if not st["ciclos"] else max(1, min(4, round(st["variacion"] or 1)))
    last = ps[-1]
    nxt = _d(last[0]) + timedelta(days=round(L))
    while (_d(t) - nxt).days > 45:  # sin apuntar en mucho tiempo: se sigue con la media
        nxt += timedelta(days=round(L))
    day_n = (_d(t) - _d(last[0])).days + 1
    ov = nxt - timedelta(days=14)
    fert = (ov - timedelta(days=5), ov)
    in_period = last[0] <= t <= last[1]
    if in_period:
        fase = "regla"
    elif fert[0] <= _d(t) <= fert[1]:
        fase = "fertil"
    elif _d(t) < fert[0]:
        fase = "folicular"
    else:
        fase = "lutea"
    late = (_d(t) - nxt).days
    return {"inicio_ultima": last[0], "fin_ultima": last[1], "dia": day_n, "fase": fase, "en_regla": in_period,
            "proxima": _iso(nxt), "desde": _iso(nxt - timedelta(days=spread)), "hasta": _iso(nxt + timedelta(days=spread)),
            "en_dias": (nxt - _d(t)).days, "ovulacion": _iso(ov), "fertil": [_iso(fert[0]), _iso(fert[1])],
            "retraso": late if late > 0 and not in_period else 0, "media": L}


def retention_days(conn, a, b):
    """Días en los que el peso no cuenta para calibrar el gasto: los 5 antes de cada regla (retención de líquidos).
    Con píldora, los 5 antes de cada descanso. Solo si el ciclo está activado."""
    c = cfg(conn)
    if not c["activo"]:
        return set()
    out = set()
    starts = []
    if c["ciclo_metodo"] == "pildora":
        p = pill(conn)
        x = _d(a) - timedelta(days=40)
        while p and x <= _d(b) + timedelta(days=6):
            s = pill_state(p, _iso(x))
            if s and not s.get("antes") and s.get("descanso_desde"):
                starts.append(s["descanso_desde"])
            x += timedelta(days=7)
        starts = sorted(set(starts))
    else:
        dd = days(conn)
        starts = [p[0] for p in periods(conn, dd)]
        pr = predict(conn, b, dd)
        if pr:
            starts.append(pr["proxima"])
    for s in starts:
        for i in range(1, 6):
            d = _iso(_d(s) - timedelta(days=i))
            if a <= d <= b:
                out.add(d)
    return out


def weight_effect(conn):
    """Cuánto sube de media tu peso los 5 días antes de la regla frente a la semana anterior a esos días."""
    from .core import get_day_row
    starts = [p[0] for p in periods(conn)][-6:]
    diffs = []
    for s in starts:
        pre = [get_day_row(conn, _iso(_d(s) - timedelta(days=i)))["weight_kg"] for i in range(1, 6)]
        base = [get_day_row(conn, _iso(_d(s) - timedelta(days=i)))["weight_kg"] for i in range(9, 16)]
        pre, base = [x for x in pre if x], [x for x in base if x]
        if len(pre) >= 2 and len(base) >= 2:
            diffs.append(sum(pre) / len(pre) - sum(base) / len(base))
    return {"kg": round(sum(diffs) / len(diffs), 1) if diffs else None, "ciclos": len(diffs)}


# ------------------------------------------------------------------ todo junto (para la web y el agente) ---

def summary(conn, t=None, desde=None, hasta=None, detalle=False):
    from .core import supplements_taken, shift
    t = t or _today()
    c = cfg(conn)
    out = {"activo": c["activo"], "metodo": c["ciclo_metodo"], "sexo": c["sexo"],
           "ajustes": {k.replace("ciclo_", ""): c[k] for k in SETTINGS}, "hoy": t,
           "opciones": {"flujo": FLOWS, "sintomas": [[k, SYMPTOM_LABEL[k]] for k in SYMPTOMS], "animo": MOODS, "relaciones": SEX, "pruebas": TESTS,
                        "pautas": list(PAUTAS)}}
    a, b = desde or shift(t, -120), hasta or shift(t, 60)
    dd = days(conn)
    out["dias"] = {d: x for d, x in dd.items() if a <= d <= b}
    out["hoy_apuntado"] = dd.get(t)
    st = stats(conn, dd)
    out["stats"] = st
    out["peso"] = weight_effect(conn)
    if c["ciclo_metodo"] == "pildora":
        p = pill(conn, any_state=True)
        out["pildora"] = None
        if p:
            s = pill_state(p, t) or {}
            # tomadas en este blíster y olvidos en 90 días (días de toma sin apuntarla)
            tk = {r[0] for r in conn.execute("SELECT DISTINCT date FROM entries WHERE food_id=? AND deleted_at IS NULL AND date>=?", (p["id"], shift(t, -120)))}
            taken = t in tk  # (la píldora puede estar oculta en Comida: por eso no se mira en la lista de suplementos)
            tom = olv = de = 0
            if s.get("inicio"):
                for i in range(min(s["dia"], s["on"])):
                    d = shift(s["inicio"], i)
                    de += 1
                    tom += d in tk
            first = max(shift(t, -89), p["supp_cycle_start"] or t)
            x = first
            while x < t:
                sx = pill_state(p, x)
                if sx and not sx.get("antes") and not sx["descanso"] and x not in tk and x >= (p.get("created_at") or "")[:10]:
                    olv += 1
                x = shift(x, 1)
            out["pildora"] = {"id": p["id"], "nombre": p["name"], "hora": p.get("supp_time"), "aviso": bool(p.get("supp_notify", 1)),
                              "pauta": p.get("supp_cycle") or "28+0", "inicio": p.get("supp_cycle_start"), "estado": s, "tomada": taken,
                              "toca_hoy": bool(s) and not s.get("antes") and not s.get("descanso"), "tomadas_blister": tom, "de_blister": de,
                              "olvidos_90": olv, "oculta": bool(p["hidden"]), "tomadas": sorted(tk)}
        out["prediccion"] = None
    else:
        pr = predict(conn, t, dd)
        if pr and c["ciclo_metodo"] != "ninguno":
            pr["fertil"] = None
            pr["ovulacion"] = None
            if pr["fase"] == "fertil":
                pr["fase"] = "lutea" if _d(t) > _d(pr["inicio_ultima"]) + timedelta(days=14) else "folicular"
        out["prediccion"] = pr
    if detalle and desde and hasta:  # desde Evolución: lo del periodo (cada día) y la comparación con regla / sin regla
        out["periodo"] = {"desde": desde, "hasta": hasta, "dias": period_days(conn, desde, hasta)}
        out["comparacion"] = compare(conn, hasta)
    return out


def compare(conn, end=None, span=180):
    """Días con regla (o sangrado, con la píldora) frente al resto, como en «Alcohol y descanso»: sueño de esa noche, pulso,
    HRV, recuperación, pasos, lo comido y cuántos síntomas. «Resto» son los días a más de 3 días de cualquier sangrado (los de
    alrededor no cuentan en ningún lado: ni son regla ni son un día cualquiera). Se mira en los últimos `span` días (180 por
    defecto), porque en un mes solo hay unos 5 días de regla."""
    from .core import shift, today as _t
    from . import watch as W
    t = min(end or _t(), _t())
    a = shift(t, -(span - 1))
    dd = days(conn, shift(a, -3), shift(t, 3))
    bleed = {d for d, x in dd.items() if x.get("flow") in BLEED}
    if not bleed:
        return None
    rec = {x["fecha"]: x["puntos"] for x in W.recovery_range(conn, span, t)["dias"]}
    steps = {r[0]: r[1] for r in conn.execute("SELECT date, steps FROM days WHERE date>=? AND date<=? AND steps IS NOT NULL", (a, t))}
    eaten = {r[0]: r[1] for r in conn.execute("SELECT e.date, SUM(e.kcal) FROM entries e JOIN days d ON d.date=e.date AND d.status='cerrado' "
                                              "WHERE e.deleted_at IS NULL AND e.date>=? AND e.date<=? GROUP BY e.date", (a, t))}
    rhr = {r[0]: r[1] for r in conn.execute("SELECT substr(start,1,10), AVG(value) FROM metric_samples WHERE kind='fc_reposo' AND start>=? AND start<=? GROUP BY 1",
                                            (a, t + "T23:59:59"))}
    rows_ = []
    for i in range(span):
        d = shift(a, i)
        if d in bleed:
            g = "con"
        elif not any(shift(d, k) in bleed for k in range(-3, 4)):
            g = "sin"
        else:
            continue
        n = W.sleep_night(conn, d)  # la noche que acaba esa mañana
        x = dd.get(d) or {}
        rows_.append({"g": g, "dormido": n["dormido_min"] if n else None, "puntos": n["puntos"] if n else None,
                      "fc": ((n or {}).get("fc") or {}).get("media"), "hrv": ((n or {}).get("hrv") or {}).get("media"), "rec": rec.get(d),
                      "pasos": steps.get(d), "kcal": eaten.get(d), "fc_reposo": rhr.get(d), "sintomas": len(x.get("symptoms") or []) if x else None,
                      "animo_bajo": (1 if x.get("mood") in ("irritable", "triste", "ansiosa") else 0) if x.get("mood") else None})

    def grp(xs):
        if not xs:
            return None
        av = lambda k, r=1: (lambda v: round(sum(v) / len(v), r) if v else None)([x[k] for x in xs if x[k] is not None])
        return {"dias": len(xs), "dormido_min": av("dormido", 0), "puntos": av("puntos", 0), "fc": av("fc"), "hrv": av("hrv"),
                "recuperacion": av("rec", 0), "pasos": av("pasos", -2), "kcal": av("kcal", -1), "fc_reposo": av("fc_reposo"),
                "sintomas": av("sintomas"), "animo_bajo_pct": (lambda v: round(100 * sum(v) / len(v)) if v else None)([x["animo_bajo"] for x in xs if x["animo_bajo"] is not None])}
    return {"desde": a, "hasta": t, "con": grp([x for x in rows_ if x["g"] == "con"]), "sin": grp([x for x in rows_ if x["g"] == "sin"])}


def period_days(conn, a, b):
    """Cada día del periodo (para «Días»): sangrado, síntomas, ánimo, nota y, con la píldora, si tocaba y si se tomó."""
    from .core import shift, today as _t
    c = cfg(conn)
    dd = days(conn, a, b)
    p = pill(conn, any_state=True) if c["ciclo_metodo"] == "pildora" else None
    tk = {r[0] for r in conn.execute("SELECT DISTINCT date FROM entries WHERE food_id=? AND deleted_at IS NULL AND date>=? AND date<=?", (p["id"], a, b))} if p else set()
    out, d, t = [], a, _t()
    while d <= min(b, t):
        x = dd.get(d) or {}
        st = pill_state(p, d) if p else None
        toca = bool(st) and not st.get("antes") and not st.get("descanso")
        out.append({"fecha": d, "flow": x.get("flow"), "symptoms": x.get("symptoms") or [], "mood": x.get("mood"), "note": x.get("note"),
                    "pildora": None if not p else ("tomada" if d in tk else "descanso" if st and st.get("descanso") else "olvido" if toca and d < t else "toca" if toca else None)})
        d = shift(d, 1)
    return out


def save_settings(conn, data, source="web"):
    """Ajustes del ciclo; con píldora: pauta, primer día del blíster y hora (en el suplemento de la píldora)."""
    from .core import set_setting, update_food, create_food, _time
    for k, v in data.items():
        key = "ciclo_" + k if not k.startswith("ciclo_") else k
        if key not in SETTINGS:
            continue
        v = "" if v is None else str(v)
        if key == "ciclo_on":
            v = "1" if v in ("1", "true", "True") else "0"
        elif key == "ciclo_metodo" and v not in METODOS:
            raise ValidationError("Anticonceptivo: %s" % ", ".join(METODOS))
        elif key == "ciclo_aviso_regla" and v not in ("no", "0", "1", "2"):
            raise ValidationError("Aviso de la regla: no, 0, 1 o 2 días antes")
        elif key in ("ciclo_aviso_pildora", "ciclo_aviso_retraso", "ciclo_relaciones"):
            v = "1" if v in ("1", "true", "True") else "0"
        set_setting(conn, key, v, source)
    metodo = cfg(conn)["ciclo_metodo"]
    p = pill(conn, any_state=True)
    if metodo == "pildora":
        pauta = data.get("pauta")
        if pauta is not None and pauta not in PAUTAS:
            raise ValidationError("Pauta: %s" % ", ".join(PAUTAS))
        if not p:
            from . import supp_catalog as SC
            p = create_food(conn, SC.food_data("pildora"), source)
            p = pill(conn, any_state=True)
        upd = {"hidden": 0, "supp_when": "diario"}
        if pauta:
            on, off = PAUTAS[pauta]
            upd["supp_cycle"] = "%d+%d" % (on, off)
        elif not p.get("supp_cycle"):
            upd["supp_cycle"] = "21+7"
        if data.get("inicio"):
            from .core import _date
            upd["supp_cycle_start"] = _date(data["inicio"])
        elif not p.get("supp_cycle_start"):
            upd["supp_cycle_start"] = _today()
        if "hora" in data:
            upd["supp_time"] = _time(data["hora"]) if data["hora"] else None
        if "ciclo_aviso_pildora" in data or "aviso_pildora" in data:
            upd["supp_notify"] = 1 if str(data.get("aviso_pildora", data.get("ciclo_aviso_pildora"))) in ("1", "true", "True") else 0
        update_food(conn, p["id"], upd, source, apply_open_days=False)
    elif p and not p["hidden"]:
        update_food(conn, p["id"], {"hidden": 1}, source, apply_open_days=False)  # sin píldora: deja de salir y de avisar
    return summary(conn)
