"""Datos del reloj (o del móvil) aplicados a Salud: entrenos detectados, pulsaciones de un entreno, sueño y día a día.

Todo sale de lo que ya se guarda tal cual llega (`hc_sessions`, `metric_samples`, `step_buckets`), sea de Health Connect
o de Apple Salud y de cualquier marca: aquí no hay nada propio de ningún fabricante.
"""
from __future__ import annotations

import json
from datetime import datetime, timedelta

from .db import ValidationError, NotFound, rows, row, tx, ts

HEVY = ("com.hevy", "com.hevyapp.hevy")
# Zonas de pulsaciones por % de la FC máxima (las mismas que Zepp, Garmin, Polar…)
ZONES = [("z1", "Moderado", 0.5), ("z2", "Intensivo", 0.6), ("z3", "Aeróbico", 0.7), ("z4", "Anaeróbico", 0.8), ("z5", "VO₂ máx.", 0.9)]
# Fases del sueño de Health Connect (SleepSessionRecord.STAGE_TYPE_*) y de Apple Salud (ya traducidas en ios.py)
STAGE = {"1": "awake", "2": "light", "3": "awake", "4": "light", "5": "deep", "6": "rem", "7": "awake", "0": "light",
         "despierto": "awake", "dormido": "light", "ligero": "light", "profundo": "deep", "rem": "rem", "en_cama": "bed",
         "awake": "awake", "light": "light", "deep": "deep", "sleeping": "light"}


# Pulso: algunas apps (Mi Fitness en Apple Salud) no guardan cada medida sino el mínimo y el máximo de cada hora, con la
# muestra abarcando la hora entera. Eso no es una medida: no cuenta para medias ni para la línea, solo como rango.
FC_POINT = "(end IS NULL OR julianday(end) - julianday(start) < 10.0 / 1440)"
FC_RANGE = "(end IS NOT NULL AND julianday(end) - julianday(start) >= 10.0 / 1440)"


def _dt(s):
    return datetime.fromisoformat(str(s)[:19])


def _mins(a, b):
    return max(0.0, (b - a).total_seconds() / 60)


# ----------------------------------------------------------------- entrenos detectados ---

def _type_of(conn, t):
    from .core import _hc_type
    return _hc_type(t)


def _groups(conn, d):
    """Sesiones del día (sin las caminatas) agrupadas: las que se solapan son el mismo entreno (Hevy y el reloj, p. ej.)."""
    ses = []
    for r in rows(conn.execute("SELECT rowid AS id, * FROM hc_sessions WHERE substr(start,1,10)=? ORDER BY start", (d,))):
        r["tipo"] = _type_of(conn, r["type"])
        if r["tipo"] == "caminata":
            continue
        r["a"], r["b"] = _dt(r["start"]), _dt(r["end"] or r["start"])
        ses.append(r)
    # Dos sesiones son el mismo entreno si se solapan al menos la mitad de la más corta (el reloj y Hevy grabando a la vez).
    # Dos entrenos seguidos (correr y luego fuerza) no se juntan aunque uno empiece justo al acabar el otro.
    def ov(x, y):
        o = _mins(max(x["a"], y["a"]), min(x["b"], y["b"]))
        return o >= 0.5 * max(1.0, min(_mins(x["a"], x["b"]), _mins(y["a"], y["b"])))
    groups = []
    for r in ses:
        g = next((g for g in groups if any(ov(r, i) for i in g["items"])), None)
        if g:
            g["items"].append(r)
            g["a"], g["b"] = min(g["a"], r["a"]), max(g["b"], r["b"])
        else:
            groups.append({"a": r["a"], "b": r["b"], "items": [r]})
    return groups


CARDIO = {"carrera", "bici", "natación"}


def detected(conn, d):
    """Entrenos detectados de un día, cada uno con su estado: asociada (a un entreno), importada, descartada o pendiente."""
    from .core import _date
    d = _date(d)
    wos = rows(conn.execute("SELECT id, title, start_time, duration_min, activity_id FROM workouts WHERE date=? AND deleted_at IS NULL", (d,)))
    acts = [r[0] for r in conn.execute("SELECT a.id FROM activities a WHERE a.date=? AND a.deleted_at IS NULL AND a.type<>'caminata' "
                                       "AND NOT EXISTS(SELECT 1 FROM workouts w WHERE w.activity_id=a.id)", (d,))]
    linked = {it["workout_id"] for g in _groups(conn, d) for it in g["items"] if it["workout_id"]}
    imported = {int(it["status"].split(":")[1]) for g in _groups(conn, d) for it in g["items"] if (it["status"] or "").startswith("importada:")}
    spare = [("w", w["id"]) for w in wos if not w["start_time"] and w["id"] not in linked] + [("a", a) for a in acts if a not in imported]
    out = []
    gs = _groups(conn, d)
    # Entrenos de Hevy que ya tienen su sesión del reloj (unida a mano o solapada): esos no se unen a otra «por cercanía»
    taken = set(linked)
    for g in gs:
        for w in wos:
            if w["start_time"]:
                ws = datetime.fromisoformat("%sT%s:00" % (d, w["start_time"][:5]))
                if _mins(max(ws, g["a"]), min(ws + timedelta(minutes=w["duration_min"] or 60), g["b"])) > 0:
                    taken.add(w["id"])
    for g in gs:
        its = g["items"]
        st = next((i["status"] for i in its if i["status"]), None)
        wid = next((i["workout_id"] for i in its if i["workout_id"]), None)
        how = "elegido"
        if wid:
            estado = "asociada"
        elif st == "descartada":
            estado = "descartada"
        elif st and st.startswith("importada"):
            estado = "importada"
        else:
            estado, how = "pendiente", None
            best = None  # el entreno subido que más se solape (Hevy manda); con 30 min de margen si no se solapa ninguno
            for w in wos:
                if w["start_time"]:
                    ws = datetime.fromisoformat("%sT%s:00" % (d, w["start_time"][:5]))
                    we = ws + timedelta(minutes=w["duration_min"] or 60)
                    o = _mins(max(ws, g["a"]), min(we, g["b"]))
                    # Sin solaparse, solo se une si está a menos de 30 min, ese entreno aún no tiene sesión y no es cardio
                    # (una carrera justo después de la pesa es otro entreno: te lo pregunta)
                    near = (ws <= g["b"] + timedelta(minutes=30) and we >= g["a"] - timedelta(minutes=30) and w["id"] not in taken
                            and not any(i["tipo"] in CARDIO for i in its))
                    if (o > 0 or near) and (best is None or o > best[0]):
                        best = (o, w)
            if best:
                estado, wid, how = "asociada", best[1]["id"], "auto"
            if estado == "pendiente" and spare:  # entreno sin hora o actividad a mano: cubre uno cada uno
                k, i = spare.pop(0)
                estado, how = ("asociada", "auto") if k == "w" else ("importada", "auto")
                wid = i if k == "w" else None
        apps = []
        for i in its:
            a = "Hevy" if (i["origin"] or "") in HEVY else "Reloj" if i["origin"] else "Móvil"
            if a not in apps:
                apps.append(a)
        main = next((i for i in its if (i["origin"] or "") in HEVY), its[0])
        w = next((x for x in wos if x["id"] == wid), None)
        out.append({"id": its[0]["id"], "fecha": d, "inicio": g["a"].strftime("%H:%M"), "fin": g["b"].strftime("%H:%M"),
                    "minutos": round(_mins(g["a"], g["b"])), "tipo": main["tipo"], "titulo": next((i["title"] for i in its if i["title"]), None),
                    "origen": " + ".join(apps), "estado": estado, "como": how, "workout_id": wid, "entreno": w["title"] if w else None,
                    "sesiones": [{"id": i["id"], "inicio": i["start"][11:16], "fin": (i["end"] or "")[11:16], "minutos": round(_mins(i["a"], i["b"])),
                                  "app": "Hevy" if (i["origin"] or "") in HEVY else i["origin"], "tipo": i["tipo"]} for i in its]})
    return out


def pending(conn, days=7):
    """Entrenos detectados sin resolver de los últimos días (los días cerrados no cuentan)."""
    from .core import today, shift
    out, t = [], today()
    for i in range(days):
        d = shift(t, -i)
        r = conn.execute("SELECT status FROM days WHERE date=?", (d,)).fetchone()
        if r and r["status"] == "cerrado":
            continue
        out += [g for g in detected(conn, d) if g["estado"] == "pendiente"]
    return sorted(out, key=lambda x: (x["fecha"], x["inicio"]))


def _group_of(conn, sid):
    r = conn.execute("SELECT start FROM hc_sessions WHERE rowid=?", (sid,)).fetchone()
    if not r:
        raise NotFound("Entreno detectado %s no encontrado" % sid)
    d = r["start"][:10]
    for g in _groups(conn, d):
        if any(i["id"] == sid for i in g["items"]):
            return d, [i["id"] for i in g["items"]]
    raise NotFound("Entreno detectado %s no encontrado" % sid)


def resolve(conn, sid, accion, data=None, source="web"):
    """descartar · recuperar · asociar {workout_id} · importar {tipo?, intensidad?, kcal_netas?, titulo?}. Vale para todo el grupo
    (si el reloj y Hevy registraron el mismo entreno, se resuelven juntos). Nunca se borra lo recibido."""
    data = data or {}
    d, ids = _group_of(conn, int(sid))
    q = ",".join("?" * len(ids))
    if accion == "descartar":
        with tx(conn, "sesion_descartar", source, d, ref=sid):
            conn.execute("UPDATE hc_sessions SET status='descartada', workout_id=NULL, resolved_at=? WHERE rowid IN (%s)" % q, (ts(), *ids))
    elif accion == "recuperar":
        with tx(conn, "sesion_recuperar", source, d, ref=sid):
            conn.execute("UPDATE hc_sessions SET status=NULL, workout_id=NULL, resolved_at=NULL WHERE rowid IN (%s)" % q, ids)
    elif accion == "asociar":
        wid = int(data.get("workout_id") or 0)
        if not conn.execute("SELECT 1 FROM workouts WHERE id=? AND deleted_at IS NULL", (wid,)).fetchone():
            raise ValidationError("Entreno %s no encontrado" % wid)
        with tx(conn, "sesion_asociar", source, d, ref=sid, payload={"workout_id": wid}):
            conn.execute("UPDATE hc_sessions SET status=NULL, workout_id=?, resolved_at=? WHERE rowid IN (%s)" % q, (wid, ts(), *ids))
    elif accion == "importar":
        from .core import add_activity
        g = next(x for x in detected(conn, d) if x["id"] in ids)
        hr = window_hr(conn, datetime.fromisoformat("%sT%s:00" % (d, g["inicio"])), datetime.fromisoformat("%sT%s:00" % (d, g["fin"])))
        kc = data.get("kcal_netas")
        if kc is None and hr and hr.get("kcal"):
            kc = hr["kcal"]["propuesta"]
        a = add_activity(conn, {"date": d, "type": data.get("tipo") or g["tipo"] if (data.get("tipo") or g["tipo"]) != "entreno" else "otro",
                                "minutes": g["minutos"], "intensity": data.get("intensidad") or "normal", "kcal_net": kc,
                                "description": data.get("titulo") or g["titulo"] or "Entreno del reloj"}, source)
        with tx(conn, "sesion_importar", source, d, ref=sid, payload={"activity_id": a["id"]}):
            conn.execute("UPDATE hc_sessions SET status=?, workout_id=NULL, resolved_at=? WHERE rowid IN (%s)" % q, ("importada:%d" % a["id"], ts(), *ids))
    else:
        raise ValidationError("Acción no válida: descartar, recuperar, asociar o importar")
    return next(x for x in detected(conn, d) if x["id"] in ids)


# ----------------------------------------------------------------- pulsaciones de un rato ---

def _profile(conn, d):
    from .core import settings, age_on, weight_for_energy
    s = settings(conn)
    kg = weight_for_energy(conn, d, s)[0]
    age = age_on(s, d)
    sex = (s.get("sexo") or "H").upper()[:1]
    h = float(s["altura_cm"]) if s.get("altura_cm") not in (None, "") else 170
    bmr = None if kg is None or age is None else 10 * kg + 6.25 * h - 5 * age + (5 if sex == "H" else -161)
    hrmax = float(s["fc_max"]) if s.get("fc_max") not in (None, "") else (220 - age if age else 190)
    return {"kg": kg, "age": age, "sex": sex, "bmr": bmr, "hrmax": hrmax}


def keytel(hr, kg, age, sex):
    """kcal/min BRUTAS según las pulsaciones (Keytel et al. 2005, sin VO₂máx)."""
    if sex == "M":
        return max(0.0, (-20.4022 + 0.4472 * hr - 0.1263 * kg + 0.074 * age) / 4.184)
    return max(0.0, (-55.0969 + 0.6309 * hr + 0.1988 * kg + 0.2017 * age) / 4.184)


def window_steps(conn, a, b):
    """Pasos contados entre a y b (los tramos que lo cruzan, en proporción). None si no hay tramos."""
    n, seen = 0.0, False
    for r in conn.execute("SELECT start, end, steps FROM steps_v WHERE start<? AND end>?",
                          (b.strftime("%Y-%m-%dT%H:%M:%S"), a.strftime("%Y-%m-%dT%H:%M:%S"))):
        if not r["end"]:
            continue
        s0, s1 = _dt(r["start"]), _dt(r["end"])
        tot = (s1 - s0).total_seconds()
        if tot <= 0 or tot > 3 * 3600:
            continue
        ov = (min(s1, b) - max(s0, a)).total_seconds()
        if ov > 0:
            n += r["steps"] * ov / tot
            seen = True
    return round(n) if seen else None


def window_hr(conn, a, b, agent_kcal=None, sets=None):
    """Pulsaciones entre a y b: muestras, cobertura, media/máx./mín., zonas, picos y gasto estimado por varias vías.
    None si no hay pulsaciones suficientes (menos del 60 % de los minutos)."""
    pts = [(_dt(r["start"]), r["value"], r["vmin"], r["vmax"]) for r in conn.execute(
        "SELECT start, value, vmin, vmax FROM metric_samples WHERE kind='fc' AND start>=? AND start<=? ORDER BY start",
        (a.strftime("%Y-%m-%dT%H:%M:%S"), b.strftime("%Y-%m-%dT%H:%M:%S")))]
    dur = _mins(a, b)
    if not pts or dur < 3:
        return None
    mins = {int(_mins(a, t)) for t, *_ in pts}
    cov = min(1.0, len(mins) / max(1, round(dur)))
    if cov < 0.6:
        return {"cobertura": round(cov, 2), "muestras": len(pts)}
    p = _profile(conn, a.date().isoformat())
    vals = [v for _, v, *_ in pts]
    gaps = [(t2 - t1).total_seconds() for (t1, *_), (t2, *_) in zip(pts, pts[1:])]
    top = max((mx if mx is not None else v) for _, v, _, mx in pts)
    low = min((mn if mn is not None else v) for _, v, mn, _ in pts)
    # Zonas: minutos en cada una (cada muestra vale hasta la siguiente, como mucho 2 min)
    lims = [int(p["hrmax"] * f) for _, _, f in ZONES]
    zt = [0.0] * len(ZONES)
    below = 0.0
    for i, (t, v, *_) in enumerate(pts):
        w = min(2.0, (gaps[i] / 60) if i < len(gaps) else 1.0)
        k = max((j for j, l in enumerate(lims) if v >= l), default=None)
        if k is not None:
            zt[k] += w
        else:
            below += w
    # Por debajo de la zona 1 (menos del 50 % de tu máximo): descansos largos o andar suave
    zones = [{"zona": "z0", "nombre": "Suave", "desde": None, "hasta": lims[0] - 1, "min": round(below, 1)}] + [
        {"zona": z, "nombre": n, "desde": lims[j], "hasta": (lims[j + 1] - 1) if j + 1 < len(lims) else int(p["hrmax"]),
         "min": round(zt[j], 1)} for j, (z, n, _) in enumerate(ZONES)]
    # Picos (cada esfuerzo): máximos locales que sobresalen ≥ 8 lpm de lo que hay alrededor
    peaks = []
    for i in range(1, len(vals) - 1):
        if vals[i] >= vals[i - 1] and vals[i] > vals[i + 1]:
            lo_ = min(vals[max(0, i - 3):i + 4])
            if vals[i] - lo_ >= 8 and (not peaks or (pts[i][0] - pts[peaks[-1]][0]).total_seconds() >= 90):
                peaks.append(i)
    kc = None
    if p["kg"] and p["age"] and p["bmr"]:
        rest = p["bmr"] / 1440
        gross = 0.0
        for i, (t, v, *_) in enumerate(pts):
            w = min(2.0, (gaps[i] / 60) if i < len(gaps) else 1.0)
            gross += keytel(v, p["kg"], p["age"], p["sex"]) * w
        gross *= dur / max(1, sum(min(2.0, g / 60) for g in gaps) + 1)  # a toda la duración
        fc_net = max(0, gross - rest * dur)
        # Lo que dice el propio reloj (registro de kcal de ese rato): son TOTALES (con el metabolismo), se pasan a netas
        wr = None
        for r in conn.execute("SELECT start, end, value, origin FROM metric_samples WHERE kind='kcal_totales' AND start<=? AND end>=?",
                              (b.strftime("%Y-%m-%dT%H:%M:%S"), a.strftime("%Y-%m-%dT%H:%M:%S"))):
            if (r["origin"] or "") in HEVY or not r["end"]:
                continue
            ra, rb = _dt(r["start"]), _dt(r["end"])
            if _mins(max(a, ra), min(b, rb)) >= 0.8 * min(dur, _mins(ra, rb)) and _mins(ra, rb) >= 0.5 * dur:
                wr = {"brutas": round(r["value"]), "netas": round(max(0, r["value"] - rest * _mins(ra, rb))), "min": round(_mins(ra, rb))}
        # Cuenta la del agente (que ve todo esto al estimar); las otras dos son datos para él y para comparar
        kc = {"agente": None if agent_kcal is None else round(agent_kcal), "pulso": round(fc_net), "pulso_brutas": round(gross),
              "reloj": wr, "reposo_min": round(rest, 2)}
    out = {"inicio": a.strftime("%H:%M"), "fin": b.strftime("%H:%M"), "minutos": round(dur), "muestras": len(pts),
           "cada_s": round(sorted(gaps)[len(gaps) // 2]) if gaps else None, "cobertura": round(cov, 2),
           "media": round(sum(vals) / len(vals)), "max": round(top), "min": round(low), "fc_max_ref": int(p["hrmax"]),
           "zonas": zones, "picos": [pts[i][0].strftime("%H:%M") for i in peaks], "kcal": kc,
           "serie": [[t.strftime("%H:%M:%S"), round(v)] for t, v, *_ in pts], "pasos": window_steps(conn, a, b)}
    if sets:
        out["series_trabajo"] = sets
        out["cuadra"] = abs(len(peaks) - sets) <= max(1, round(0.15 * sets))
    return out


def workout_hr(conn, wid):
    """Pulsaciones de un entreno: siempre en el rato de Hevy; si el reloj unido siguió después, se avisa."""
    w = row(conn.execute("SELECT * FROM workouts WHERE id=? AND deleted_at IS NULL", (wid,)).fetchone())
    if not w or not w["start_time"]:
        return None
    a = datetime.fromisoformat("%sT%s:00" % (w["date"], w["start_time"][:5]))
    b = a + timedelta(minutes=w["duration_min"] or 60)
    nota = None
    for g in detected(conn, w["date"]):  # la sesión del reloj unida a este entreno
        if g["workout_id"] != wid:
            continue
        rel = [x for x in g["sesiones"] if x["app"] != "Hevy" and x["fin"]]  # solo las del reloj (la copia de Hevy no cuenta)
        if not rel:
            continue
        gb = datetime.fromisoformat("%sT%s:00" % (w["date"], max(x["fin"] for x in rel)))
        # Cuenta siempre el rato de Hevy (de «Empezar» a «Terminar»); del reloj solo se avisa si siguió después
        if (gb - b) >= timedelta(minutes=3):
            nota = {"quien": "reloj", "min": round(_mins(b, gb))}
    ag = None
    if w["activity_id"]:
        r = conn.execute("SELECT kcal_net FROM activities WHERE id=? AND deleted_at IS NULL", (w["activity_id"],)).fetchone()
        ag = r["kcal_net"] if r else None
    sets = conn.execute("SELECT COUNT(*) FROM workout_sets s JOIN workout_exercises e ON e.id=s.exercise_id WHERE e.workout_id=? "
                        "AND s.type<>'calentamiento'", (wid,)).fetchone()[0]
    out = window_hr(conn, a, b, ag, sets)
    if out is not None and nota:
        out["recorte"] = nota
    return out


def day_hr(conn, d):
    """Pulsaciones del día entero (para la gráfica) y su resumen."""
    pts = [[r["start"][11:16], round(r["value"])] for r in conn.execute(
        "SELECT start, value FROM metric_samples WHERE kind='fc' AND substr(start,1,10)=? AND " + FC_POINT + " ORDER BY start", (d,))]
    # Rangos por hora (mín.–máx. de cada tramo), juntando lo que llega de la misma hora en varios envíos
    rg = [[r["start"][11:16], r["end"][11:16] if r["end"][:10] == d else "24:00", round(r["lo"]), round(r["hi"])] for r in conn.execute(
        "SELECT start, MAX(end) AS end, MIN(COALESCE(vmin, value)) AS lo, MAX(COALESCE(vmax, value)) AS hi FROM metric_samples "
        "WHERE kind='fc' AND substr(start,1,10)=? AND " + FC_RANGE + " GROUP BY start ORDER BY start", (d,))]
    if not pts and not rg:
        return None
    rest = conn.execute("SELECT value FROM metric_samples WHERE kind='fc_reposo' AND substr(start,1,10)=? ORDER BY start DESC LIMIT 1", (d,)).fetchone()
    v = [x[1] for x in pts]
    ws = []
    for r in conn.execute("SELECT start_time, duration_min, title FROM workouts WHERE date=? AND deleted_at IS NULL AND start_time IS NOT NULL AND duration_min", (d,)):
        a = datetime.fromisoformat(d + "T" + r["start_time"][:5])
        ws.append({"inicio": a.strftime("%H:%M"), "fin": min(a + timedelta(minutes=r["duration_min"]), datetime.fromisoformat(d + "T23:59")).strftime("%H:%M"), "titulo": r["title"]})
    sl = []  # sueño de ese día (la noche que acaba, siestas y la que empieza), recortado al día
    d0, d1 = datetime.fromisoformat(d + "T00:00"), datetime.fromisoformat(d + "T23:59")
    for r in _latest_sleep(rows(conn.execute("SELECT start, end, origin, received_at FROM metric_samples WHERE kind='sueno' AND end IS NOT NULL AND start<=? AND end>=?",
                          (d + "T23:59:59", d + "T00:00:00")))):
        a, b = max(_dt(r["start"]), d0), min(_dt(r["end"]), d1)
        if b > a:
            sl.append({"inicio": a.strftime("%H:%M"), "fin": b.strftime("%H:%M")})
    if not pts:  # solo rangos por hora: sin media (no hay medidas), mínimo y máximo de los rangos
        hi = max(rg, key=lambda x: x[3])
        return {"serie": [], "rangos": rg, "media": None, "max": hi[3], "min": min(x[2] for x in rg), "max_hora": "%s–%s" % (hi[0], hi[1]),
                "muestras": 0, "reposo": round(rest[0]) if rest else None, "entrenos": ws, "sueno": sl}
    mx = max(pts, key=lambda x: x[1])
    return {"serie": pts, "rangos": rg, "media": round(sum(v) / len(v)), "max": max(v), "min": min(v), "max_hora": mx[0], "muestras": len(pts),
            "reposo": round(rest[0]) if rest else None, "entrenos": ws, "sueno": sl}


# ----------------------------------------------------------------- sueño ---

def _latest_sleep(rs):
    """Si la app reescribe una noche (Zepp la corrige y la manda otra vez con otro id), quedan dos registros casi iguales:
    del mismo origen y solapados más de la mitad, solo cuenta el último que llegó."""
    keep = []
    for r in sorted(rs, key=lambda x: x.get("received_at") or "", reverse=True):
        a, b = _dt(r["start"]), _dt(r["end"] or r["start"])
        dup = False
        for k in keep:
            if (k.get("origin") or "") != (r.get("origin") or ""):
                continue
            ka, kb = _dt(k["start"]), _dt(k["end"] or k["start"])
            ov = (min(b, kb) - max(a, ka)).total_seconds()
            if ov > 0 and ov >= 0.5 * max(60, min((b - a).total_seconds(), (kb - ka).total_seconds())):
                dup = True
                break
        if not dup:
            keep.append(r)
    return keep


def _periods(rs):
    """Agrupa los registros de sueño en periodos (seguidos o con menos de 1 h entre medias): [(inicio, fin, [registros])]."""
    out = []
    for r in sorted(rs, key=lambda x: x["start"]):
        a, b = _dt(r["start"]), _dt(r["end"] or r["start"])
        if out and (a - out[-1][1]).total_seconds() <= 3600:
            out[-1] = (out[-1][0], max(out[-1][1], b), out[-1][2] + [r])
        else:
            out.append((a, b, [r]))
    return out


def _night_period(conn, d):
    """La noche de ese día (cuenta para el día en que te despiertas): de los periodos de sueño que acaban entre las 00:00 y las
    18:00, el más largo. Todo lo demás es siesta, dure lo que dure. Si un día la siesta fuese más larga que la noche, se
    tomaría como noche (y la noche como siesta): se vería en la ficha y no afecta a nada más que al sueño de ese día."""
    rs = _latest_sleep(rows(conn.execute("SELECT * FROM metric_samples WHERE kind='sueno' AND COALESCE(end, start)>? AND start<?",
                           (_shift_iso(d, -1) + "T12:00:00", d + "T18:00:00"))))
    cand = [p for p in _periods(rs) if p[1].strftime("%Y-%m-%d") == d and p[1].hour < 18]
    return max(cand, key=lambda p: (p[1] - p[0]).total_seconds()) if cand else None


def _shift_iso(d, n):
    from .core import shift
    return shift(d, n)


def _night_rows(conn, d):
    p = _night_period(conn, d)
    return p[2] if p else []


def naps(conn, d):
    """Siestas de ese día: los periodos de sueño que empiezan ese día y no son ni la noche de ese día ni la del siguiente."""
    rs = _latest_sleep(rows(conn.execute("SELECT * FROM metric_samples WHERE kind='sueno' AND start>=? AND start<?", (d + "T00:00:00", _shift_iso(d, 1) + "T00:00:00"))))
    nights = {r["key"] for n in (_night_period(conn, d), _night_period(conn, _shift_iso(d, 1))) if n for r in n[2]}
    out = []
    for a, b, grp in _periods([r for r in rs if r["key"] not in nights]):
        tot = {k: 0.0 for k in ("deep", "light", "rem", "awake")}
        for r in grp:
            dd = json.loads(r["data"] or "{}")
            for x in dd.get("stages") or []:
                tot[{"bed": "light"}.get(STAGE.get(str(x.get("stage")), "light"), STAGE.get(str(x.get("stage")), "light"))] += _mins(_dt(_local(x["start_time"])), _dt(_local(x["end_time"])))
        fc = conn.execute("SELECT AVG(value) FROM metric_samples WHERE kind='fc' AND " + FC_POINT + " AND start>=? AND start<=?",
                          (a.strftime("%Y-%m-%dT%H:%M:%S"), b.strftime("%Y-%m-%dT%H:%M:%S"))).fetchone()[0]
        asleep = _mins(a, b) - tot["awake"]
        out.append({"inicio": a.strftime("%H:%M"), "fin": b.strftime("%H:%M"), "minutos": round(asleep),
                    "fases_min": {k: round(v) for k, v in tot.items()} if sum(tot.values()) else None, "fc": round(fc) if fc else None})
    return out


def sleep_night(conn, d, goal_min=None):
    rs = _night_rows(conn, d)
    if not rs:
        return None
    segs = []
    for r in rs:
        dd = json.loads(r["data"] or "{}")
        if dd.get("stages"):
            for s in dd["stages"]:
                segs.append((STAGE.get(str(s.get("stage")), "light"), _dt(_local(s["start_time"])), _dt(_local(s["end_time"]))))
        elif dd.get("stage") is not None:
            segs.append((STAGE.get(str(dd["stage"]), "light"), _dt(r["start"]), _dt(r["end"] or r["start"])))
        else:
            segs.append(("light", _dt(r["start"]), _dt(r["end"] or r["start"])))
    # «En cama» (Apple Salud): si hay fases, sobra (solapa con ellas); si es lo único que hay (Mi Fitness solo da cuándo te
    # acuestas y te levantas), cuenta como dormido pero sin fases
    bed = [x for x in segs if x[0] == "bed"]
    segs = [x for x in segs if x[0] != "bed"] or [("light", s_, e_) for _, s_, e_ in bed]
    sin_fases = not [x for x in segs if x[0] != "light"] and bool(bed) and len(segs) == len(bed)
    segs.sort(key=lambda x: x[1])
    a, b = segs[0][1], max(x[2] for x in segs)
    tot = {k: 0.0 for k in ("deep", "light", "rem", "awake")}
    for k, s, e in segs:
        tot[k] += _mins(s, e)
    asleep = tot["deep"] + tot["light"] + tot["rem"]
    wakes = sum(1 for k, s, e in segs if k == "awake" and s > a and e < b)
    wakes_long = sum(1 for k, s, e in segs if k == "awake" and s > a and e < b and _mins(s, e) >= 5)  # los de más de 5 min (referencia NSF)
    wake_list = [[s.strftime("%H:%M"), round(_mins(s, e), 1)] for k, s, e in segs if k == "awake" and s > a and e < b]
    from .core import get_setting
    goal = goal_min or float(get_setting(conn, "sueno_objetivo_min") or 480)  # 8 h por defecto (adultos: 7–9 h)

    def avg(kind, lo=None):
        r = conn.execute("SELECT AVG(value), MIN(value) FROM metric_samples WHERE kind=? AND start>=? AND start<=?" + (" AND " + FC_POINT if kind == "fc" else ""),
                         (kind, a.strftime("%Y-%m-%dT%H:%M:%S"), b.strftime("%Y-%m-%dT%H:%M:%S"))).fetchone()
        return None if r[0] is None else {"media": round(r[0], 1), "min": round(r[1], 1)}
    # Puntuación (0–100): duración frente al objetivo 45 · continuidad 25 · regularidad 20 · profundo + REM 10
    p_dur = 45 * min(1.0, asleep / goal)
    p_cont = 25 * max(0.0, 1 - max(0, wakes - 1) * 0.1 - max(0.0, tot["awake"] - 10) / 60)
    prev = []
    from .core import shift
    for i in range(1, 15):
        x = _night_rows(conn, shift(d, -i))
        if x:
            st = _dt(x[0]["start"])
            prev.append(st.hour * 60 + st.minute + (1440 if st.hour < 12 else 0))
    bed = a.hour * 60 + a.minute + (1440 if a.hour < 12 else 0)
    dev = abs(bed - sorted(prev)[len(prev) // 2]) if len(prev) >= 3 else 0
    p_reg = 20 * max(0.0, 1 - max(0, dev - 30) / 120)
    # HRV: se compara contigo (media de tus noches anteriores, al menos 3)
    hb = []
    for i in range(1, 29):
        x = _night_rows(conn, shift(d, -i))
        if x:
            a2, b2 = _dt(x[0]["start"]), max(_dt(r["end"] or r["start"]) for r in x)
            v = conn.execute("SELECT AVG(value) FROM metric_samples WHERE kind='hrv' AND start>=? AND start<=?",
                             (a2.strftime("%Y-%m-%dT%H:%M:%S"), b2.strftime("%Y-%m-%dT%H:%M:%S"))).fetchone()[0]
            if v:
                hb.append(v)
    dr = (tot["deep"] + tot["rem"]) / asleep if asleep else 0
    p_q = 5 if sin_fases else 10 * min(1.0, dr / 0.4)  # sin fases no se sabe: se queda a medias
    return {"fecha": d, "inicio": a.strftime("%H:%M"), "fin": b.strftime("%H:%M"), "dormido_min": round(asleep), "en_cama_min": round(_mins(a, b)),
            "fases_min": {k: round(v) for k, v in tot.items()}, "sin_fases": sin_fases, "despertares": wakes, "despertares_largos": wakes_long, "despertares_lista": wake_list, "objetivo_min": round(goal),
            "puntos": round(p_dur + p_cont + p_reg + p_q), "partes": {"duracion": round(p_dur), "continuidad": round(p_cont), "regularidad": round(p_reg), "fases": round(p_q)},
            "desvio_hora_min": round(dev) if prev else None,
            "segmentos": [[k, s.strftime("%H:%M"), e.strftime("%H:%M")] for k, s, e in segs],
            "fc": avg("fc"), "hrv": avg("hrv"), "resp": avg("resp"), "spo2": avg("spo2"),
            "hrv_base": round(sum(hb) / len(hb), 1) if len(hb) >= 3 else None, "hrv_noches": len(hb), "siestas": naps(conn, d)}


def _local(iso):
    from .core import _local_dt
    return _local_dt(iso).strftime("%Y-%m-%dT%H:%M:%S")


def sleep_goal_hint(conn):
    """Lo que duermes cuando puedes alargar: media de las noches de viernes y sábado y de las que te levantas ≥ 1 h más
    tarde de lo normal (sin saber si había alarma, son las que más se parecen a dormir lo que pide el cuerpo)."""
    from .core import today, shift
    t, nights = today(), []
    for i in range(1, 57):  # 8 semanas
        n = sleep_night(conn, shift(t, -i), goal_min=480)
        if n:
            nights.append((shift(t, -i), n))
    if len(nights) < 5:
        return None
    wake = lambda n: int(n["fin"][:2]) * 60 + int(n["fin"][3:])
    med = sorted(wake(n) for _, n in nights)[len(nights) // 2]
    free = [n for d, n in nights if datetime.fromisoformat(d).weekday() in (5, 6) or wake(n) >= med + 60]
    if len(free) < 4:
        return None
    m = sum(n["dormido_min"] for n in free) / len(free)
    return {"min": int(round(m / 5) * 5), "noches": len(free)}


# ----------------------------------------------------------------- día a día con el reloj ---

# ------------------------------------------------------------------ día a día (NEAT sin pasos) con el reloj ---
#
# Por qué así (resumen; detalle en docs/NEAT.md):
# - Las kcal de un reloj de muñeca fallan mucho en valor absoluto (revisiones: error medio > 30 % en todas las marcas) y cada
#   marca se equivoca a su manera (a Eulogio el suyo le da de más, a Raquel el suyo de menos). Los PASOS sí son fiables.
# - Pero el error de un mismo reloj es bastante constante de un día a otro: sirve para saber si HOY te has movido más o menos
#   que en tus días normales, no para saber cuántas kcal fueron. Así que se usa en relativo, frente a ti mismo:
#     1) kcal activas del reloj de cada día, sin los entrenos (fuente elegida por coherencia con los pasos);
#     2) con tus días anteriores, cuánto «da» tu reloj por paso: activas ≈ a + b·pasos (ajuste robusto);
#     3) lo que HOY se sale de eso (residuo) es movimiento que no son pasos: de pie, cargar, bailar, tareas…;
#     4) se pasa a NUESTRA escala con la relación entre nuestras kcal por paso y las del reloj (así se anula su sesgo);
#     5) sugerencia = tu día a día habitual (lo que has elegido o aceptado en tus días cerrados) + ese residuo, encogido
#        hacia lo habitual según lo fiable que sea (cuántos días hay y si el dato de hoy es raro).
# - El nivel absoluto lo pone la calibración con el peso (que escala los niveles): el reloj solo mueve cada día arriba o
#   abajo. Nada cuenta dos veces: los pasos y los entrenos se quitan antes, en las unidades del propio reloj.

NEAT_TOP = 1.5   # la sugerencia como mucho 1,5 veces el nivel más alto («Muy activo»); más es casi seguro un fallo del dato


def _active_sources(conn, d, prof=None):
    """Las kcal activas del reloj de un día por cada fuente que haya, SIN los entrenos:
    - «registros»: registros de kcal activas con su app (o los de Zepp, que los guarda como «totales» pero son los de actividad:
      su ritmo está por debajo del metabolismo basal, así que no pueden ser totales); los que caen en un entreno se quitan;
    - «agregado»: el total del día que calcula Health Connect (suma todas las apps; sin origen), menos los entrenos.
    {fuente: kcal}."""
    prof = prof or _profile(conn, d)
    rest_min = (prof["bmr"] or 1700) / 1440
    a, b = d + "T00:00:00", _shift_iso(d, 1) + "T00:00:00"
    wks = []
    for r in conn.execute("SELECT date, start_time, duration_min FROM workouts WHERE date=? AND deleted_at IS NULL AND start_time IS NOT NULL", (d,)):
        w0 = datetime.fromisoformat("%sT%s:00" % (r["date"], r["start_time"][:5]))
        wks.append((w0, w0 + timedelta(minutes=r["duration_min"] or 60)))
    wks += [(_dt(r["start"]), _dt(r["end"])) for r in conn.execute("SELECT start, end FROM hc_sessions WHERE substr(start,1,10)=? AND end IS NOT NULL", (d,))]
    in_wk = lambda s0, e0: any(_mins(max(s0, x), min(e0, y)) >= 0.5 * max(1, _mins(s0, e0)) for x, y in wks)
    out = {}
    reg = {}  # por app: el iPhone y la app del reloj apuntan las mismas kcal de andar; se toma la app que más tenga, sin sumar
    for r in conn.execute("SELECT kind, start, end, value, origin FROM metric_samples WHERE kind IN ('kcal_activas','kcal_totales') AND start>=? AND start<? AND end IS NOT NULL",
                          (a, b)):
        if (r["origin"] or "") in HEVY or r["value"] is None:
            continue
        s0, e0 = _dt(r["start"]), _dt(r["end"])
        mins = max(1.0, _mins(s0, e0))
        if r["kind"] == "kcal_activas" and not r["origin"] and mins >= 23 * 60:
            continue  # el agregado del día: aparte
        if r["kind"] == "kcal_totales" and r["value"] / mins >= rest_min * 0.9:
            continue  # de verdad totales (con el metabolismo): no son de actividad
        if in_wk(s0, e0):
            continue
        o = r["origin"] or ""
        reg[o] = reg.get(o, 0.0) + r["value"]
    if reg:
        out["registros"] = round(max(reg.values()), 1)
    ag = conn.execute("SELECT SUM(value) FROM metric_samples WHERE kind='kcal_activas' AND origin IS NULL AND substr(start,1,10)=? AND "
                      "(julianday(end)-julianday(start))>=0.95", (d,)).fetchone()[0]
    if ag is not None:
        ex = 0.0
        for w in rows(conn.execute("SELECT id FROM workouts WHERE date=? AND deleted_at IS NULL AND start_time IS NOT NULL", (d,))):
            k = ((workout_hr(conn, w["id"]) or {}).get("kcal") or {})
            ex += (k.get("reloj") or {}).get("netas") or k.get("agente") or k.get("pulso") or 0
        out["agregado"] = round(max(0.0, ag - ex), 1)
    return out


def _robust_line(xs, ys):
    """Recta robusta y = a + b·x (Theil–Sen: mediana de las pendientes; aguanta días raros) y la dispersión de los
    residuos (MAD × 1,4826, como una desviación típica que no se deja arrastrar por los raros)."""
    n = len(xs)
    sl = sorted((ys[j] - ys[i]) / (xs[j] - xs[i]) for i in range(n) for j in range(i + 1, n) if abs(xs[j] - xs[i]) >= 300)
    if len(sl) < 5:
        return None
    b = sl[len(sl) // 2]
    ints = sorted(y - b * x for x, y in zip(xs, ys))
    a = ints[n // 2]
    res = sorted(abs(y - a - b * x) for x, y in zip(xs, ys))
    mad = res[n // 2] * 1.4826
    my, mx = sum(ys) / n, sum(xs) / n
    sxy = sum((x - mx) * (y - my) for x, y in zip(xs, ys)); sxx = sum((x - mx) ** 2 for x in xs); syy = sum((y - my) ** 2 for y in ys)
    r = sxy / (sxx * syy) ** 0.5 if sxx and syy else 0.0
    return {"a": a, "b": b, "sd": max(mad, 15.0), "r": r, "n": n}


def neat_history(conn, d, days=42):
    """Días anteriores para comparar: pasos y kcal activas del reloj (por fuente), sin los días con entreno (las kcal del
    entreno se reparten distinto según la app y ensucian la relación con los pasos) ni los de cama."""
    from .core import shift
    prof = _profile(conn, d)
    out = []
    for i in range(1, days + 1):
        x = shift(d, -i)
        r = conn.execute("SELECT steps, neat_kcal, status FROM days WHERE date=?", (x,)).fetchone()
        if not r or not r["steps"]:
            continue
        if conn.execute("SELECT 1 FROM workouts WHERE date=? AND deleted_at IS NULL UNION SELECT 1 FROM hc_sessions WHERE substr(start,1,10)=?", (x, x)).fetchone():
            continue
        if r["neat_kcal"] is not None and r["neat_kcal"] < 1:
            continue  # en cama o enfermo
        src = _active_sources(conn, x, prof)
        if src:
            out.append({"fecha": x, "pasos": r["steps"], "src": src, "neat": r["neat_kcal"], "cerrado": r["status"] == "cerrado"})
    return out


def neat_hint(conn, d, en):
    """Día a día sugerido con el reloj (ver arriba). None si no hay kcal activas del reloj ese día."""
    from .core import NEAT_LEVELS, get_setting
    src_today = _active_sources(conn, d)
    if not src_today:
        return None
    f = en.get("neat_factor") or 1
    lv = [(k, l, v * f) for k, l, v in NEAT_LEVELS]
    top = lv[-1][2]
    steps = en.get("steps") or 0
    if not steps:
        r = conn.execute("SELECT steps FROM days WHERE date=?", (d,)).fetchone()
        steps = (r and r["steps"]) or 0
    steps_k = en.get("steps_kcal_raw") or 0
    k_step = steps_k / steps if steps else None  # nuestras kcal por paso hoy (dependen del peso y la zancada)
    hist = neat_history(conn, d)
    # Lo habitual: la mediana de lo que has elegido o aceptado en tus días cerrados (los últimos 28 con dato); si aún no hay, «Normal»
    chosen = sorted(x["neat"] for x in hist if x["cerrado"] and x["neat"] is not None)[-28:] or \
        sorted(r[0] for r in conn.execute("SELECT neat_kcal FROM days WHERE status='cerrado' AND neat_kcal IS NOT NULL AND date<? ORDER BY date DESC LIMIT 28", (d,)))
    base = chosen[len(chosen) // 2] if chosen else 150 * f
    # Fuente: la que más se parece a los pasos en tus días (un reloj que mide bien sube y baja con lo que andas); si empatan,
    # los registros con su app antes que el total sin origen
    pref = (get_setting(conn, "neat_fuente") or "auto").strip()
    fits = {}
    for k in ("registros", "agregado"):
        pts = [(x["pasos"], x["src"][k]) for x in hist if k in x["src"]]
        if len(pts) >= 8:
            fit = _robust_line([p[0] for p in pts], [p[1] for p in pts])
            if fit and fit["b"] > 0:
                fits[k] = fit
    cands = [k for k in src_today if k in fits] or list(src_today)
    if pref in src_today:
        fuente = pref
    else:
        fuente = max(cands, key=lambda k: ((fits.get(k) or {}).get("r", -1), k == "registros"))
    act = src_today[fuente]
    fit = fits.get(fuente)
    out = {"fuente": fuente, "fuentes": src_today, "reloj_activas": round(act), "pasos": round(steps_k), "base": round(base),
           "factor": round(f, 2), "dias": (fit or {}).get("n", 0), "entrenos": 0}
    if fit and k_step:
        # Lo que el reloj «da» por tus pasos de hoy y lo que se sale de lo normal, en sus unidades y luego en las nuestras
        exp = fit["a"] + fit["b"] * steps
        res = act - exp
        z = res / fit["sd"]
        scale = max(0.33, min(3.0, k_step / fit["b"]))
        # cuánto fiarse: con más días y mejor relación con los pasos, más; un dato muy raro (z > 3) casi no mueve
        w = fit["n"] / (fit["n"] + 10) * (0.5 + 0.5 * max(0.0, min(1.0, fit["r"])))
        # Un día de fiesta (bailar, horas de pie) puede salirse mucho de verdad; otro día, salirse tanto suele ser un fallo del dato
        party = bool((conn.execute("SELECT party FROM days WHERE date=?", (d,)).fetchone() or [0])[0])
        lim = (4.0 if party else 3.0) * fit["sd"]
        if abs(z) > 3 and not party:
            w *= 0.5
        adj = w * max(-lim, min(lim, res)) * scale
        kcal = base + adj
        conf = "alta" if fit["n"] >= 21 and fit["r"] >= 0.5 and abs(z) <= 2 else "media" if fit["n"] >= 10 and abs(z) <= 3 else "baja"
        out.update({"metodo": "relativo", "esperado_reloj": round(exp), "residuo_reloj": round(res), "z": round(z, 1), "escala": round(scale, 2),
                    "peso": round(w, 2), "ajuste": round(adj), "r_pasos": round(fit["r"], 2), "confianza": conf,
                    "raro": abs(z) > 3 and not party, "fiesta": party})
    else:
        # Aún no hay días para comparar (hacen falta unos 8 sin entreno): lo de antes, pero con prudencia — lo que queda del
        # reloj tras quitar NUESTRAS kcal de pasos, a medias con lo habitual (las dos escalas no son la misma)
        raw = max(0.0, act - steps_k)
        kcal = 0.5 * base + 0.5 * min(raw, top * NEAT_TOP)
        out.update({"metodo": "inicial", "resto_bruto": round(raw), "confianza": "baja", "raro": raw > top * NEAT_TOP})
    kcal = max(0.0, min(top * NEAT_TOP, kcal))
    kcal = round(kcal / 10) * 10
    near = min(lv, key=lambda x: abs(x[2] - kcal))
    out.update({"kcal": int(kcal), "nivel": near[0], "nombre": near[1], "resto": int(kcal)})
    return out


def sleep_range(conn, days=30, end=None):
    """Noches de los últimos días (para la tarjeta de Evolución) y su resumen."""
    from .core import today, shift
    t = end or today()
    out = []
    for i in range(days - 1, -1, -1):
        d = shift(t, -i)
        n = sleep_night(conn, d)
        if n:
            out.append({"fecha": d, "dormido_min": n["dormido_min"], "puntos": n["puntos"], "inicio": n["inicio"], "fin": n["fin"],
                        "despertares": n.get("despertares_largos"), "hrv": (n["hrv"] or {}).get("media"), "fc": (n["fc"] or {}).get("media"), "fases_min": n["fases_min"]})
    if not out:
        return {"noches": [], "resumen": None}
    sies = [{"fecha": shift(t, -i), "min": sum(x["minutos"] for x in naps(conn, shift(t, -i)))} for i in range(days - 1, -1, -1)]
    bed = [int(x["inicio"][:2]) * 60 + int(x["inicio"][3:]) for x in out]
    bed = [b + 1440 if b < 720 else b for b in bed]
    mb = sum(bed) / len(bed)
    up = [int(x["fin"][:2]) * 60 + int(x["fin"][3:]) for x in out]
    mu = sum(up) / len(up)
    rhr = [r[0] for r in conn.execute("SELECT value FROM metric_samples WHERE kind='fc_reposo' AND start>=? AND start<?", (shift(t, -days), shift(t, 1)))]
    avg = lambda k: (lambda v: round(sum(v) / len(v), 1) if v else None)([x[k] for x in out if x.get(k) is not None])
    wk = [x for x in out if datetime.fromisoformat(x["fecha"]).weekday() < 5]
    we = [x for x in out if datetime.fromisoformat(x["fecha"]).weekday() >= 5]
    from .core import get_setting
    return {"noches": out, "siestas": sies, "resumen": {"media_min": round(avg("dormido_min")), "puntos": round(avg("puntos")), "noches": len(out),
            "hora_media": "%02d:%02d" % (int(mb // 60) % 24, int(mb % 60)), "desvio_min": round((sum((b - mb) ** 2 for b in bed) / len(bed)) ** 0.5),
            "levanta_media": "%02d:%02d" % (int(mu // 60) % 24, int(mu % 60)), "levanta_desvio_min": round((sum((u - mu) ** 2 for u in up) / len(up)) ** 0.5),
            "despertares": avg("despertares"),
            "hrv": avg("hrv"), "fc_dormido": avg("fc"), "fc_reposo": round(sum(rhr) / len(rhr)) if rhr else None,
            "entre_semana_min": round(sum(x["dormido_min"] for x in wk) / len(wk)) if wk else None, "finde_min": round(sum(x["dormido_min"] for x in we) / len(we)) if we else None,
            "objetivo_min": round(float(get_setting(conn, "sueno_objetivo_min") or 480))}}


def fc_range(conn, days=30, end=None):
    """Pulso de cada día (para Evolución): en reposo (el del reloj), media y máximo del día."""
    from .core import today, shift
    t = end or today()
    out = []
    for i in range(days - 1, -1, -1):
        d = shift(t, -i)
        # media solo con medidas de verdad; mínimo y máximo también con los rangos por hora (Mi Fitness)
        r = conn.execute("SELECT AVG(CASE WHEN " + FC_POINT + " THEN value END), MAX(COALESCE(vmax, value)), COUNT(*), MIN(COALESCE(vmin, value)) "
                         "FROM metric_samples WHERE kind='fc' AND substr(start,1,10)=?", (d,)).fetchone()
        rest = conn.execute("SELECT value FROM metric_samples WHERE kind='fc_reposo' AND substr(start,1,10)=? ORDER BY start DESC LIMIT 1", (d,)).fetchone()
        if r[2] or rest:
            out.append({"fecha": d, "reposo": round(rest[0]) if rest else None, "media": round(r[0]) if r[0] else None, "max": round(r[1]) if r[1] else None,
                        "min": round(r[3]) if r[3] else None})
    rv = [x["reposo"] for x in out if x["reposo"]]
    p = _profile(conn, t)
    obs = conn.execute("SELECT MAX(value) FROM metric_samples WHERE kind='fc' AND start>=?", (shift(t, -365),)).fetchone()[0]
    half = len(rv) // 2
    return {"dias": out, "reposo_media": round(sum(rv) / len(rv)) if rv else None, "reposo_ultimo": rv[-1] if rv else None,
            "tendencia": round(sum(rv[half:]) / len(rv[half:]) - sum(rv[:half]) / len(rv[:half]), 1) if half >= 3 else None,
            "perfil": {"edad": p["age"], "sexo": p["sex"], "fc_max_usada": int(p["hrmax"]), "fc_max_formula": round(208 - 0.7 * p["age"]) if p["age"] else None,
                       "fc_max_observada": round(obs) if obs else None},
            "fuera_de_rango": [x["fecha"] for x in out if x["reposo"] and (x["reposo"] > 100 or x["reposo"] < 40)]}


def recovery_range(conn, days=30, end=None):
    """Recuperación de cada mañana (0–100): la HRV y el pulso dormido de esa noche frente a tu media de las 30 noches anteriores,
    y la puntuación del sueño. 40 % HRV, 30 % pulso, 30 % sueño (sin HRV: 50/50). Hace falta tener al menos 5 noches antes."""
    from .core import today, shift
    t = end or today()
    nights = {}
    for i in range(days + 30 - 1, -1, -1):
        d = shift(t, -i)
        n = sleep_night(conn, d)
        if n:
            nights[d] = {"hrv": (n["hrv"] or {}).get("media"), "fc": (n["fc"] or {}).get("media"), "sueno": n["puntos"]}
    clamp = lambda x: max(0, min(100, x))
    out = []
    for i in range(days - 1, -1, -1):
        d = shift(t, -i)
        n = nights.get(d)
        if not n:
            continue
        prev = [nights[x] for x in nights if shift(d, -30) <= x < d]
        bh = [x["hrv"] for x in prev if x["hrv"]]
        bf = [x["fc"] for x in prev if x["fc"]]
        if len(prev) < 5 or not bf or not n["fc"]:
            out.append({"fecha": d, "puntos": None, "noches_base": len(prev)})
            continue
        mh, mf = (sum(bh) / len(bh) if bh else None), sum(bf) / len(bf)
        fs = clamp(50 - 250 * (n["fc"] / mf - 1))
        hs = clamp(50 + 250 * (n["hrv"] / mh - 1)) if mh and n["hrv"] else None
        sc = 0.4 * hs + 0.3 * fs + 0.3 * n["sueno"] if hs is not None else 0.5 * fs + 0.5 * n["sueno"]
        out.append({"fecha": d, "puntos": round(sc), "hrv": n["hrv"] and round(n["hrv"]), "hrv_base": mh and round(mh), "fc": round(n["fc"]),
                    "fc_base": round(mf), "sueno": n["sueno"], "partes": {"hrv": hs and round(hs), "fc": round(fs), "sueno": n["sueno"]}})
    ok = [x for x in out if x["puntos"] is not None]
    return {"dias": out, "ultimo": ok[-1] if ok else None, "media": round(sum(x["puntos"] for x in ok) / len(ok)) if ok else None,
            "faltan": None if ok else max(0, 5 - max([x.get("noches_base", 0) for x in out] or [0]))}


def naps_summary(conn, d, days=30):
    """Siestas de los últimos días hasta d: cuántas y cuánto duran de media."""
    from .core import shift
    xs = [x for i in range(days) for x in naps(conn, shift(d, -i))]
    return {"dias": days, "n": len(xs), "media_min": round(sum(x["minutos"] for x in xs) / len(xs)) if xs else None}


def sleep_avg7(conn, d):
    """Tu semana: media de las 7 noches anteriores a d (sin contarla), para comparar la noche con lo tuyo. None con menos de 3."""
    from .core import shift
    ns = [n for n in (sleep_night(conn, shift(d, -i)) for i in range(1, 8)) if n]
    if len(ns) < 3:
        return None
    def m(k):
        v = [x for x in (k(n) for n in ns) if x is not None]
        return round(sum(v) / len(v), 1) if v else None
    bed = lambda n: (lambda v: v + 1440 if v < 720 else v)(int(n["inicio"][:2]) * 60 + int(n["inicio"][3:]))
    return {"noches": len(ns), "inicio_min": m(bed), "dormido_min": m(lambda n: n["dormido_min"]), "deep": m(lambda n: n["fases_min"].get("deep")),
            "rem": m(lambda n: n["fases_min"].get("rem")), "despertares": m(lambda n: n.get("despertares_largos")), "fc": m(lambda n: (n["fc"] or {}).get("media"))}


def alcohol_rest(conn, days=30, end=None):
    """Alcohol y descanso: gramos por día del periodo y cómo fueron las noches después de beber frente a las demás
    (sueño, hora de dormirte, pulso dormido, HRV y recuperación), también por cantidad: hasta 20 g (≈ 2 cañas), 20–50 g y más."""
    from .core import today, shift, alcohol_by_day
    t = end or today()
    a = shift(t, -(days - 1))
    alc = alcohol_by_day(conn, a, t)
    rec = {x["fecha"]: x["puntos"] for x in recovery_range(conn, days + 1, shift(t, 1))["dias"]}
    nights = []
    for i in range(days):
        d = shift(a, i)
        n = sleep_night(conn, shift(d, 1))  # la noche de ese día es la que acaba a la mañana siguiente
        if not n:
            continue
        bed = int(n["inicio"][:2]) * 60 + int(n["inicio"][3:])
        nights.append({"fecha": d, "g": alc.get(d, 0), "dormido": n["dormido_min"], "acostarse": bed + 1440 if bed < 720 else bed,
                       "fc": (n["fc"] or {}).get("media"), "hrv": (n["hrv"] or {}).get("media"), "rec": rec.get(shift(d, 1)), "puntos": n["puntos"]})

    def grp(xs):
        if not xs:
            return None
        av = lambda k: (lambda v: round(sum(v) / len(v), 1) if v else None)([x[k] for x in xs if x[k] is not None])
        b = av("acostarse")
        return {"noches": len(xs), "dormido_min": av("dormido"), "acostarse": None if b is None else "%02d:%02d" % (int(b // 60) % 24, int(b % 60)),
                "acostarse_min": b, "fc": av("fc"), "hrv": av("hrv"), "recuperacion": av("rec"), "puntos": av("puntos")}
    bands = [("hasta 20 g", 0.1, 20), ("20–50 g", 20, 50), ("más de 50 g", 50, 10 ** 6)]
    tot = sum(alc.values())
    alguna = bool(alc) or bool(alcohol_by_day(conn, shift(t, -365), t))  # para que la tarjeta no desaparezca en un periodo sin beber
    party = {r[0] for r in conn.execute("SELECT date FROM days WHERE party=1 AND date>=? AND date<=?", (a, t))}
    return {"alguna_vez": alguna, "dias": [{"fecha": shift(a, i), "g": alc.get(shift(a, i), 0), "fiesta": shift(a, i) in party} for i in range(days)],
            "fiestas_sin_apuntar": sorted(d for d in party if d not in alc), "total_g": round(tot, 1),
            "dias_con": len(alc), "por_semana_g": round(tot / days * 7, 1), "kcal": round(tot * 7), "max": max(alc.items(), key=lambda x: x[1]) if alc else None,
            "sin": grp([x for x in nights if not x["g"]]), "con": grp([x for x in nights if x["g"]]),
            "por_cantidad": [{"rango": l, **(grp([x for x in nights if lo <= x["g"] < hi]) or {"noches": 0})} for l, lo, hi in bands]}
