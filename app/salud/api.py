"""Router único de la API. Lo usan el servidor HTTP y la CLI del chat, de modo
que una operación hecha desde el chat es exactamente la misma que desde la web."""
from __future__ import annotations

import re

from . import core
from . import training as T
from . import hevy as H
from .db import ClosedDayError, NotFound, ValidationError, rev, today, shift, tx, ts

ROUTES = []


def route(method, pattern):
    def deco(fn):
        ROUTES.append((method, re.compile("^" + pattern + "$"), fn))
        return fn
    return deco


class ApiError(Exception):
    def __init__(self, status, message, extra=None):
        super().__init__(message)
        self.status, self.message, self.extra = status, message, extra or {}


def dispatch(conn, method, path, query=None, body=None, source="web"):
    query, body = query or {}, body or {}
    for m, rx, fn in ROUTES:
        if m != method:
            continue
        mt = rx.match(path)
        if mt:
            try:
                return fn(conn, query, body, source, *mt.groups())
            except ClosedDayError as e:
                raise ApiError(409, str(e), {"code": "dia_cerrado"})
            except NotFound as e:
                raise ApiError(404, str(e))
            except ValidationError as e:
                raise ApiError(400, str(e))
            except KeyError as e:
                raise ApiError(400, "Falta el campo %s" % e)
    raise ApiError(404, "La ruta %s %s no existe. No hay más rutas que estas: %s" % (method, path, "; ".join(route_list())))


def _pretty(rx):
    t = rx.pattern[1:-1]
    t = t.replace(r"(\d{4}-\d{2}-\d{2})", "<fecha>").replace(r"(\d+)", "<id>").replace(r"(\w+)", "<clave>")
    t = t.replace("([a-z0-9_-]{1,40})", "<clave>").replace("(favorite|hidden|deleted)", "favorite|hidden|deleted")
    return t


def route_list():
    """Todas las rutas que existen, agrupadas por ruta: «GET|PUT /api/settings»."""
    seen = {}
    for m, rx, fn in ROUTES:
        seen.setdefault(_pretty(rx), []).append(m)
    return ["%s %s" % ("|".join(ms), p) for p, ms in seen.items()]


def _bool(v):
    return str(v).lower() in ("1", "true", "si", "sí", "yes")


@route("GET", r"/api/rev")
def _rev(c, q, b, s):
    return {"rev": rev(c), "today": today()}


@route("GET", r"/api/state")
def _state(c, q, b, s):
    st = core.day_state(c, q.get("date"))
    st["workouts"] = T.day_workouts(c, st["date"])
    return st


@route("GET", r"/api/catalog")
def _catalog(c, q, b, s):
    inc = _bool(q.get("all", "0"))
    return {"foods": core.list_foods(c, inc), "templates": core.list_templates(c, inc), "rev": rev(c)}


@route("GET", r"/api/foods/(\d+)")
def _food(c, q, b, s, fid):
    from .nutrition import get_food
    return core.food_summary(c, get_food(c, int(fid)))


@route("GET", r"/api/foods/search")
def _search(c, q, b, s):
    term = core._norm(q.get("q", ""))
    return [f for f in core.list_foods(c, True) if term in core._norm(f["name"]) or term in core._norm(f.get("original_name") or "") or term in core._norm(f.get("brand") or "")]


@route("POST", r"/api/foods")
def _food_new(c, q, b, s):
    return core.create_food(c, b, s)


@route("PUT", r"/api/foods/(\d+)")
def _food_upd(c, q, b, s, fid):
    apply_open = b.pop("apply_open_days", True)
    return core.update_food(c, int(fid), b, s, apply_open)


@route("POST", r"/api/foods/(\d+)/(favorite|hidden|deleted)")
def _food_flag(c, q, b, s, fid, flag):
    return core.set_food_flag(c, int(fid), flag, b.get("value", True), s)


@route("GET", r"/api/summary")
def _summary(c, q, b, s):
    """Para el perfil: desde cuándo, cuántos días apuntados y cerrados, entrenos y el peso de entonces y de ahora."""
    d0, nd = c.execute("SELECT MIN(date), COUNT(DISTINCT date) FROM entries WHERE deleted_at IS NULL").fetchone()
    closed = c.execute("SELECT COUNT(*) FROM days WHERE status='cerrado'").fetchone()[0]
    nw = c.execute("SELECT COUNT(*) FROM workouts WHERE deleted_at IS NULL AND date>=?", (d0 or "9999",)).fetchone()[0]
    w = c.execute("SELECT weight_kg FROM days WHERE weight_kg IS NOT NULL ORDER BY date LIMIT 1").fetchone()
    wl = c.execute("SELECT weight_kg FROM days WHERE weight_kg IS NOT NULL ORDER BY date DESC LIMIT 1").fetchone()
    return {"since": d0, "days_logged": nd, "days_closed": closed, "workouts": nw, "weight_first": w and w[0], "weight_last": wl and wl[0]}


@route("GET", r"/api/foods/(\d+)/usage")
def _food_usage(c, q, b, s, fid):
    return core.food_usage(c, int(fid))


@route("POST", r"/api/foods/(\d+)/replace")
def _food_replace(c, q, b, s, fid):
    return core.replace_food(c, int(fid), int(b["by"]), s)


@route("POST", r"/api/recipes")
def _recipe_new(c, q, b, s):
    return core.create_recipe(c, b, s)


@route("POST", r"/api/templates")
def _tpl_new(c, q, b, s):
    return core.create_template(c, b, s)


@route("GET", r"/api/templates")
def _tpl_list(c, q, b, s):
    return {"templates": core.list_templates(c, q.get("ocultas") in ("1", "true"))}


@route("GET", r"/api/templates/(\d+)")
def _tpl_get(c, q, b, s, tid):
    return core.get_template(c, int(tid))


@route("PUT", r"/api/templates/(\d+)")
def _tpl_upd(c, q, b, s, tid):
    return core.update_template(c, int(tid), b, s)


@route("DELETE", r"/api/templates/(\d+)")
def _tpl_del(c, q, b, s, tid):
    return core.update_template(c, int(tid), {"deleted": 1}, s)


# «Receta» y «comida habitual» son lo mismo: /api/recipes es otro nombre de /api/templates
@route("GET", r"/api/recipes")
def _rec_list(c, q, b, s):
    return _tpl_list(c, q, b, s)


@route("GET", r"/api/recipes/(\d+)")
def _rec_get(c, q, b, s, tid):
    return _tpl_get(c, q, b, s, tid)


@route("PUT", r"/api/recipes/(\d+)")
def _rec_upd(c, q, b, s, tid):
    return _tpl_upd(c, q, b, s, tid)


@route("DELETE", r"/api/recipes/(\d+)")
def _rec_del(c, q, b, s, tid):
    return _tpl_del(c, q, b, s, tid)


@route("POST", r"/api/templates/(\d+)/apply")
def _tpl_apply(c, q, b, s, tid):
    return core.apply_template(c, int(tid), b, s)


@route("POST", r"/api/entries")
def _entry_new(c, q, b, s):
    if b.get("estimate") or not b.get("food_id"):
        return core.add_estimate(c, b, s)
    return core.add_entry(c, b, s)


@route("PUT", r"/api/entries/(\d+)")
def _entry_upd(c, q, b, s, eid):
    return core.update_entry(c, int(eid), b, s)


@route("POST", r"/api/entries/(\d+)/image")
def _entry_img(c, q, b, s, eid):
    """Foto de algo apuntado a mano (vacía = quitarla)."""
    return T.set_entry_image(c, int(eid), data_url=b.get("data_url"), source=s)


@route("POST", r"/api/entries/(\d+)/producto")
def _entry_food(c, q, b, s, eid):
    """Convertir algo apuntado a mano en un producto (y dejarlo unido a él)."""
    return core.entry_to_food(c, int(eid), s)


@route("DELETE", r"/api/entries/(\d+)")
def _entry_del(c, q, b, s, eid):
    return core.delete_entry(c, int(eid), s)


@route("POST", r"/api/entries/(\d+)/restore")
def _entry_restore(c, q, b, s, eid):
    return core.restore_entry(c, int(eid), s)


@route("POST", r"/api/revisar/aceptar-todo")
def _accept_all(c, q, b, s):
    return core.accept_all_review(c, s)


@route("GET", r"/api/pasos/stats")
def _steps_stats(c, q, b, s):
    return core.steps_stats(c, q.get("date"), q.get("periodo"))


@route("POST", r"/api/pasos/tramos")
def _steps_buckets(c, q, b, s):
    """Pasos por tramos (mismo formato que el webhook del móvil: {"steps": [{count, start_time, end_time}]})
    o el total de un día ({"steps": N, "date": "AAAA-MM-DD"}). Para meter a mano lo que no llegó del móvil."""
    return core.ingest_health(c, b, s)


@route("PUT", r"/api/days/(\d{4}-\d{2}-\d{2})")
def _day_upd(c, q, b, s, d):
    return core.update_day(c, d, b, s)


@route("GET", r"/api/days/(\d{4}-\d{2}-\d{2})/close-check")
def _close_check(c, q, b, s, d):
    return core.close_check(c, d)


@route("POST", r"/api/days/(\d{4}-\d{2}-\d{2})/close")
def _close(c, q, b, s, d):
    return core.close_day(c, d, bool(b.get("force")), s)


@route("POST", r"/api/days/(\d{4}-\d{2}-\d{2})/reopen")
def _reopen(c, q, b, s, d):
    return core.reopen_day(c, d, b.get("reason"), s)


@route("GET", r"/api/days/(\d{4}-\d{2}-\d{2})/events")
def _day_events(c, q, b, s, d):
    return core.events(c, d)


@route("POST", r"/api/activities")
def _act_new(c, q, b, s):
    return core.add_activity(c, b, s)


@route("PUT", r"/api/activities/(\d+)")
def _act_upd(c, q, b, s, aid):
    return core.update_activity(c, int(aid), b, s)


@route("DELETE", r"/api/activities/(\d+)")
def _act_del(c, q, b, s, aid):
    return core.delete_activity(c, int(aid), s)


@route("GET", r"/api/progress")
def _progress(c, q, b, s):
    days = int(q.get("days", 90))
    b_ = min(q.get("hasta") or today(), today())  # hasta: el último día del periodo elegido (por defecto, hoy)
    a = shift(b_, -(days - 1))
    hist = core.history(c, a, b_)
    exp = core.expected_weights(hist)
    ws = core.weight_series(c, a, b_)
    for w in ws:
        w["expected"] = exp.get(w["date"])
    return {"weights": ws, "history": hist,
            "weeks": core.weekly(c, int(q.get("weeks", 12))), "calibration": core.calibration(c, apply=False),
            "body": T.list_body(c, a, b_), "steps_goal": int(float(core.settings(c).get("objetivo_pasos") or 8000)),
            "supplements": core.supplements_stats(c, 56), "training": T.summary(c, a, b_), "target": core.target_for(c, b_), "rev": rev(c),
            "first": (c.execute("SELECT MIN(date) FROM days").fetchone()[0] or b_)}


@route("GET", r"/api/calibration")
def _cal_get(c, q, b, s):
    return core.calibration(c, apply=False)


@route("PUT", r"/api/calibration")
def _cal_put(c, q, b, s):
    """Cambiar a mano los parámetros (o «auto»). Si se tocan los de la calibración, deja de ajustarse sola salvo que se pida."""
    data = {k: v for k, v in (b or {}).items() if k in core.CAL_DEFAULTS}
    if any(k in data for k in ("cal_ajuste_kcal", "cal_pasos_factor", "cal_ejercicio_factor")) and "cal_auto" not in data:
        data["cal_auto"] = "0"
    core.update_settings(c, data, s)
    return core.calibration(c, apply=False)


@route("POST", r"/api/calibration/reset")
def _cal_reset(c, q, b, s):
    core.update_settings(c, dict(core.CAL_DEFAULTS), s)
    core.set_setting(c, "cal_fecha", "", s)
    return core.calibration(c, apply=False)


@route("POST", r"/api/calibration/apply")
def _cal_apply(c, q, b, s):
    """Aplicar ya lo que estiman los datos (y volver a ajustarse sola)."""
    core.set_setting(c, "cal_fecha", "", s)
    core.update_settings(c, {"cal_auto": "1"}, s)
    return core.calibration(c, apply=True)


@route("GET", r"/api/weights")
def _weights(c, q, b, s):
    """Todos los pesajes (peso del día), para interpolar el peso corporal de cualquier fecha."""
    return [{"date": r["date"], "kg": r["weight_kg"]} for r in
            c.execute("SELECT date, weight_kg FROM days WHERE weight_kg IS NOT NULL ORDER BY date")]


# ---- entrenos
@route("GET", r"/api/workouts")
def _workouts(c, q, b, s):
    return {"workouts": T.list_workouts(c, q.get("from"), q.get("to"), int(q.get("limit", 200))),
            "exercises": T.exercise_names(c), "rev": rev(c)}


@route("GET", r"/api/workouts/(\d+)")
def _workout(c, q, b, s, wid):
    return T.get_workout(c, int(wid))


@route("POST", r"/api/workouts")
def _workout_new(c, q, b, s):
    return T.create_workout(c, b, s)


@route("PUT", r"/api/workouts/(\d+)")
def _workout_upd(c, q, b, s, wid):
    return T.update_workout(c, int(wid), b, s)


@route("DELETE", r"/api/workouts/(\d+)")
def _workout_del(c, q, b, s, wid):
    return T.delete_workout(c, int(wid), s)


@route("GET", r"/api/exercises/history")
def _ex_hist(c, q, b, s):
    return T.exercise_history(c, q.get("name", ""))


@route("GET", r"/api/exercise-settings")
def _exs_get(c, q, b, s):
    return T.exercise_settings(c)


@route("PUT", r"/api/exercise-settings")
def _exs_put(c, q, b, s):
    return T.set_exercise_settings(c, b, s)


# ---- notas (contexto personal para Claude)
@route("GET", r"/api/notes/([a-z0-9_-]{1,40})")
def _note_get(c, q, b, s, key):
    r = c.execute("SELECT body, updated_at FROM notes WHERE key=?", (key,)).fetchone()
    return {"key": key, "body": r["body"] if r else "", "updated_at": r["updated_at"] if r else None}


@route("PUT", r"/api/notes/([a-z0-9_-]{1,40})")
def _note_put(c, q, b, s, key):
    body = b.get("body")
    if not isinstance(body, str) or len(body) > 200_000:
        raise ApiError(400, "body debe ser texto (máx. 200.000 caracteres)")
    with tx(c, "set_note", s, ref=key):
        c.execute("INSERT INTO notes(key, body, updated_at) VALUES(?,?,?) ON CONFLICT(key) DO UPDATE SET body=excluded.body, updated_at=excluded.updated_at",
                  (key, body, ts()))
        if key == "claude" and body.strip():  # el agente ya hizo el inicio («Empezar con Salud»): la web da por hechos los primeros pasos
            c.execute("INSERT INTO notes(key, body, updated_at) VALUES('bienvenida', ?, ?) ON CONFLICT(key) DO UPDATE SET body=excluded.body, "
                      "updated_at=excluded.updated_at WHERE notes.body NOT LIKE 'hecho%'", ("hecho (con el agente)", ts()))
    return _note_get(c, q, b, s, key)


# ---- báscula
@route("GET", r"/api/body")
def _body(c, q, b, s):
    return T.list_body(c, q.get("from"), q.get("to"))


@route("POST", r"/api/body")
def _body_new(c, q, b, s):
    return T.add_body(c, b, s)


@route("DELETE", r"/api/body/(\d+)")
def _body_del(c, q, b, s, bid):
    return T.delete_body(c, int(bid), s)


# ---- Open Food Facts (código de barras o enlace)
@route("GET", r"/api/off")
def _off(c, q, b, s):
    """Producto de Open Food Facts por su código o enlace, y si ya lo tienes (`existing`), para no crearlo dos veces."""
    from . import off
    code = off.parse_code(q.get("q", ""))
    like = "%" + code + "%" if code else None
    existing = [dict(r) for r in c.execute(
        "SELECT id, name, brand FROM foods WHERE deleted=0 AND (code=? OR source LIKE ? OR image_source LIKE ?) ORDER BY hidden, id", (code, like, like))] if code else []
    try:
        r = off.lookup(q.get("q", ""))
    except (NotFound, ValidationError):
        if not existing:
            raise
        r = {"code": code, "missing": True}
    r["existing"] = existing
    return r


@route("POST", r"/api/foods/(\d+)/image-url")
def _food_img_url(c, q, b, s, fid):
    """Foto desde una url pública (p. ej. la de Open Food Facts): la descarga el servidor."""
    from .mcp import _descargar_imagen
    try:
        data = _descargar_imagen(b.get("url") or "")
    except ValueError as e:
        raise ValidationError(str(e))
    r = T.set_food_image(c, int(fid), data_url=data, source=s)
    if b.get("image_source"):
        c.execute("UPDATE foods SET image_source=? WHERE id=?", (b["image_source"], int(fid)))
    return r


# ---- fotos
@route("POST", r"/api/foods/(\d+)/image")
def _food_img(c, q, b, s, fid):
    return T.set_food_image(c, int(fid), data_url=b.get("data_url"), source=s)


@route("DELETE", r"/api/foods/(\d+)/image")
def _food_img_del(c, q, b, s, fid):
    return T.clear_food_image(c, int(fid), s)


@route("GET", r"/api/settings")
def _settings(c, q, b, s):
    return {"settings": core.settings(c), "targets": core.targets_list(c),
            "current_target": core.target_for(c, today())}


@route("PUT", r"/api/settings")
def _settings_upd(c, q, b, s):
    return core.update_settings(c, b, s)


@route("POST", r"/api/targets/preview")
def _target_preview(c, q, b, s):
    return core.preview_target(c, b, b.get("date"))


@route("POST", r"/api/targets")
def _target(c, q, b, s):
    return core.set_target(c, b, s)


@route("POST", r"/api/backup")
def _backup(c, q, b, s):
    return {"path": core.backup(c, b.get("reason", "manual"))}


@route("POST", r"/api/export")
def _export(c, q, b, s):
    return {"path": core.export_to_folder(c)}


@route("GET", r"/api/events")
def _events(c, q, b, s):
    return core.events(c, q.get("date"), int(q.get("limit", 100)))


# ---- Hevy
@route("GET", r"/api/hevy")
def _hevy(c, q, b, s):
    return H.status(c)


@route("PUT", r"/api/hevy")
def _hevy_key(c, q, b, s):
    return H.set_key(c, b.get("api_key"), s)


@route("GET", r"/api/supplements/catalog")
def _supp_catalog(c, q, b, s):
    from . import supp_catalog as SC
    have = {r[0] for r in c.execute("SELECT supp_key FROM foods WHERE deleted=0 AND supp_key IS NOT NULL")}
    return [dict(x, added=x["key"] in have) for x in SC.listing()]


@route("POST", r"/api/supplements/catalog/(\w+)")
def _supp_add(c, q, b, s, key):
    """Añade un suplemento del catálogo (con su dosis, cuándo se toma y su dibujo); lo que venga en el cuerpo lo cambia."""
    from . import supp_catalog as SC
    from . import training as T
    if key not in SC.BY_KEY:
        raise NotFound("No está en el catálogo: %s" % key)
    data = dict(SC.food_data(key), **(b or {}))
    if data.get("supp_cycle") and not data.get("supp_cycle_start"):
        data["supp_cycle_start"] = today()
    f = core.create_food(c, data, s)
    T.set_food_image(c, f["id"], data_url=SC.svg_data_url(key), source=s)
    return core.food_summary(c, core.N.get_food(c, f["id"]))


@route("GET", r"/api/supplements/stats")
def _supp_stats(c, q, b, s):
    return core.supplements_stats(c, int(q.get("days", 56)))


@route("POST", r"/api/supplements/illustrate")
def _supp_illustrate(c, q, b, s):
    """A los suplementos que ya tenías sin foto les pone el dibujo del catálogo que les corresponde (y su clave)."""
    from . import supp_catalog as SC
    from . import training as T
    done = []
    for x in core.supplements(c):
        f = core.N.get_food(c, x["id"])
        key = f["supp_key"] or SC.match(f["name"])
        if not key:
            continue
        if not f["supp_key"]:
            with tx(c, "update_food", s, ref=f["id"], payload={"supp_key": key}):
                core.set_supp_schedule(c, f["id"], {"supp_key": key}, s)
        if not f["image"]:
            T.set_food_image(c, f["id"], data_url=SC.svg_data_url(key), source=s)
            done.append(f["name"])
    return {"ok": True, "con_dibujo": done}


@route("GET", r"/api/activity")
def _activity(c, q, b, s):
    from . import activity as A
    return A.feed(c, q.get("before"), min(int(q.get("limit") or 60), 200), q.get("who"))


@route("POST", r"/api/hevy/agente")
def _hevy_agente(c, q, b, s):
    """Cada agente dice si él tiene el conector de Hevy (Claude sí, ChatGPT no…): se guarda por agente."""
    H.mark_agent(c, s, bool(b.get("conectado")))
    return H.status(c)


@route("POST", r"/api/hevy/sync")
def _hevy_sync(c, q, b, s):
    try:
        r = H.sync(c, bool(b.get("full")))
    except H.HevyError as e:
        raise ApiError(502, str(e))
    return {"result": r, "status": H.status(c)}


@route("POST", r"/api/hevy/import-csv")
def _hevy_csv(c, q, b, s):
    txt = (b.get("csv") or "").lstrip("\ufeff")
    if txt.lstrip().startswith(("[", "{")):
        import json as _j
        return H.import_json(c, _j.loads(txt), s)
    return T.import_hevy_csv(c, txt, s)


@route("POST", r"/api/templates/(\d+)/image")
def _tpl_img(c, q, b, s, tid):
    return T.set_template_image(c, int(tid), data_url=b.get("data_url"), source=s)


# ---- Entrenos detectados por el móvil o el reloj (uno a uno) y datos del reloj
@route("GET", r"/api/sessions")
def _ses_list(c, q, b, s):
    from . import watch as W
    if q.get("fecha"):
        return {"detectados": W.detected(c, q["fecha"])}
    n = int(q.get("dias") or 7)
    if q.get("estado") == "todos":
        out = []
        for i in range(n):
            out += W.detected(c, core.shift(core.today(), -i))
        return {"detectados": out}
    return {"detectados": W.pending(c, n)}


@route("POST", r"/api/sessions/(\d+)/(descartar|recuperar|asociar|importar)")
def _ses_do(c, q, b, s, sid, acc):
    from . import watch as W
    return W.resolve(c, int(sid), acc, b, s)


@route("GET", r"/api/workouts/(\d+)/hr")
def _wk_hr(c, q, b, s, wid):
    from . import watch as W
    return W.workout_hr(c, int(wid)) or {}


@route("GET", r"/api/days/(\d{4}-\d{2}-\d{2})/hr")
def _day_hr(c, q, b, s, d):
    from . import watch as W
    return W.day_hr(c, d) or {}


@route("GET", r"/api/sleep/(\d{4}-\d{2}-\d{2})")
def _sleep(c, q, b, s, d):
    from . import watch as W
    return {"noche": W.sleep_night(c, d), "recomendado": W.sleep_goal_hint(c), "siestas_30d": W.naps_summary(c, d, 30), "semana": W.sleep_avg7(c, d)}


@route("GET", r"/api/sleep")
def _sleep_range(c, q, b, s):
    from . import watch as W
    return W.sleep_range(c, int(q.get("dias") or 30), q.get("hasta") or None)


@route("GET", r"/api/recuperacion")
def _recovery(c, q, b, s):
    from . import watch as W
    return W.recovery_range(c, int(q.get("dias") or 30), q.get("hasta") or None)


@route("GET", r"/api/alcohol")
def _alcohol(c, q, b, s):
    from . import watch as W
    return W.alcohol_rest(c, int(q.get("dias") or 30), q.get("hasta") or None)


# ---- Ciclo: lo de hoy, ajustes, apuntar un día y «apuntar regla»
@route("GET", r"/api/ciclo")
def _ciclo(c, q, b, s):
    from . import ciclo as CY
    return CY.summary(c, q.get("date") or None, q.get("desde") or None, q.get("hasta") or None, detalle=bool(q.get("desde") and q.get("hasta")))


@route("PUT", r"/api/ciclo/ajustes")
def _ciclo_aj(c, q, b, s):
    from . import ciclo as CY
    return CY.save_settings(c, b, s)


@route("PUT", r"/api/ciclo/dia/(\d{4}-\d{2}-\d{2})")
def _ciclo_dia(c, q, b, s, d):
    from . import ciclo as CY
    return {"dia": CY.set_day(c, d, b, s), "ciclo": CY.summary(c)}


@route("POST", r"/api/ciclo/regla")
def _ciclo_regla(c, q, b, s):
    from . import ciclo as CY
    CY.set_period(c, b.get("inicio"), b.get("dias"), s)
    return CY.summary(c)


@route("GET", r"/api/fc")
def _fc_range(c, q, b, s):
    from . import watch as W
    return W.fc_range(c, int(q.get("dias") or 30), q.get("hasta") or None)


@route("PUT", r"/api/sleep/goal")
def _sleep_goal(c, q, b, s):
    m = core._num(b.get("min"), "objetivo de sueño", 240, 720)
    core.set_setting(c, "sueno_objetivo_min", str(int(m)), s)
    return {"ok": True, "min": int(m)}


# ---- Avisos al móvil (Web Push). La clave pública y el envío necesitan la carpeta del servidor (PUSH_DIR, la pone server.py)
PUSH_DIR = None


@route("GET", r"/api/push")
def _push_get(c, q, b, s):
    from . import push as P
    return {"clave": P.vapid(PUSH_DIR)[1] if PUSH_DIR else None, "avisos": P.prefs(c),
            "dispositivos": c.execute("SELECT COUNT(*) FROM push_subs").fetchone()[0]}


@route("PUT", r"/api/push")
def _push_put(c, q, b, s):
    from . import push as P
    return {"avisos": P.set_prefs(c, b, s)}


@route("POST", r"/api/push/subscribe")
def _push_sub(c, q, b, s):
    from . import push as P
    return P.subscribe(c, b.get("sub") or {}, b.get("ua") or "")


@route("POST", r"/api/push/unsubscribe")
def _push_unsub(c, q, b, s):
    from . import push as P
    return P.unsubscribe(c, b.get("endpoint") or "")


@route("POST", r"/api/push/accion")
def _push_action(c, q, b, s):
    """Un botón de un aviso: «luego» (recordar más tarde) o «tomado» (apuntar el suplemento)."""
    from . import push as P
    from .db import now_local
    try:
        return P.action(c, b.get("key"), b.get("accion"), now_local(), int(b.get("minutos") or 60))
    except ValueError as e:
        raise ValidationError(str(e))


@route("POST", r"/api/push/test")
def _push_test(c, q, b, s):
    from . import push as P
    if not PUSH_DIR:
        raise ValidationError("Los avisos solo funcionan en el servidor")
    res = P.test(PUSH_DIR, c)
    return {"enviados": sum(1 for x in res if x["ok"]), "dispositivos": res}
