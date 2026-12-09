"""iPhone (Apple Salud) → el mismo formato que Android (Health Connect + «HC Webhook»).

La app «Conduit Health Sync» manda lotes así (JSON):
  {"schemaVersion": "v1", "batchId", "deviceId", "sentAtUnixMs",
   "batches": [{"hkTypeId": "HKQuantityTypeIdentifierStepCount",
                "samples": [{"uuid", "startUnixMs", "endUnixMs", "source": {"name", "bundleId", "productType"},
                             "quantity": {"value", "unit"}  |  "workout": {"activityType", "durationSeconds", "totalEnergyKcal", "brandName"}}]}]}
Se traduce a lo que ya entiende `core.ingest_health` (pasos por tramos, medidas de la báscula y sesiones de ejercicio),
así a la web le da igual de qué móvil venga. Los pasos van con su origen (iPhone, Apple Watch, pulsera de Zepp…):
cada uno cuenta los mismos pasos, así que en cada hora cuenta el que más tenga (nunca la suma: Mi Fitness pasa a Apple Salud solo parte de los suyos). Pulsaciones, sueño,
energía, distancia, SpO2, HRV… pasan como métricas.
"""
from __future__ import annotations

import re
from datetime import datetime, timedelta, timezone

QT = "HKQuantityTypeIdentifier"
# Medidas de la báscula: tipo de Apple Salud → (lista de HC Webhook, campo del valor, cómo convertir)
BODY = {QT + "BodyMass": ("weight", "kilograms", lambda v, u: v * (0.45359237 if u == "lb" else 1)),
        QT + "BodyFatPercentage": ("body_fat", "percentage", lambda v, u: v * 100 if v <= 1 else v),
        QT + "LeanBodyMass": ("lean_body_mass", "kilograms", lambda v, u: v * (0.45359237 if u == "lb" else 1)),
        QT + "BasalBodyTemperature": None}


# Métricas: tipo de Apple Salud → (lista con el formato de HC Webhook, campo, conversión)
METRICS = {QT + "HeartRate": ("heart_rate", "bpm", None), QT + "RestingHeartRate": ("resting_heart_rate", "bpm", None),
           QT + "HeartRateVariabilitySDNN": ("heart_rate_variability", "sdnn", None),
           QT + "OxygenSaturation": ("oxygen_saturation", "percentage", lambda v: v * 100 if v <= 1 else v),
           QT + "RespiratoryRate": ("respiratory_rate", "rate", None), QT + "DistanceWalkingRunning": ("distance", "meters", None),
           QT + "ActiveEnergyBurned": ("active_calories", "calories", None), QT + "BasalEnergyBurned": ("basal_energy", "calories", None),
           QT + "VO2Max": ("vo2_max", "vo2_max", None), QT + "FlightsClimbed": ("floors_climbed", "floors", None),
           QT + "BodyTemperature": ("body_temperature", "temperature", None), QT + "BasalBodyTemperature": ("basal_body_temperature", "temperature", None)}
SLEEP = {0: "en_cama", 1: "dormido", 2: "despierto", 3: "ligero", 4: "profundo", 5: "rem"}
FLOW = {1: "sin_especificar", 2: "ligero", 3: "medio", 4: "abundante", 5: "nada"}


def is_conduit(payload):
    return isinstance(payload, dict) and "batches" in payload and "schemaVersion" in payload


def _iso(ms):
    return datetime.fromtimestamp(int(ms) / 1000, tz=timezone.utc).isoformat().replace("+00:00", "Z")


def _snake(t):
    """«traditionalStrengthTraining» → «TRADITIONAL_STRENGTH_TRAINING» (como los tipos de Health Connect)."""
    return re.sub(r"([a-z0-9])([A-Z])", r"\1_\2", str(t or "")).upper()


def to_hc(payload, since=None):
    """Lote de Conduit → dict con el formato de HC Webhook. `since` (AAAA-MM-DD): lo anterior se ignora (historial viejo)."""
    lim = None
    if since:
        lim = int(datetime.fromisoformat(since).replace(tzinfo=timezone.utc).timestamp() * 1000) - 86400000
    out = {"app_version": "conduit", "timezone": "Europe/Madrid", "steps": [], "exercise": []}
    for b in payload.get("batches") or []:
        t = b.get("hkTypeId") or ""
        for s in b.get("samples") or []:
            try:
                start, end = int(s["startUnixMs"]), int(s.get("endUnixMs") or s["startUnixMs"])
            except (KeyError, ValueError, TypeError):
                continue
            if lim and end < lim:
                continue
            src = s.get("source") or {}
            q = s.get("quantity") or {}
            if t == QT + "StepCount":
                # Solo los que cuenta el propio iPhone (o el reloj): otras apps que escriben pasos los duplicarían
                try:
                    out["steps"].append({"start_time": _iso(start), "end_time": _iso(end), "count": int(round(float(q["value"]))),
                                         "origin": _origin(src), "phone": _is_phone(src)})
                except (KeyError, ValueError, TypeError):
                    pass
            elif BODY.get(t):
                lst, key, conv = BODY[t]
                try:
                    out.setdefault(lst, []).append({"time": _iso(start), key: round(conv(float(q["value"]), q.get("unit")), 3)})
                except (KeyError, ValueError, TypeError):
                    pass
            elif t in METRICS:
                lst, key, conv = METRICS[t]
                try:
                    v = float(q["value"])
                    out.setdefault(lst, []).append({"start_time": _iso(start), "end_time": _iso(end), key: conv(v) if conv else v,
                                                    "origin": _origin(src), "metadata": {"id": s.get("uuid")}})
                except (KeyError, ValueError, TypeError):
                    pass
            elif t == "HKCategoryTypeIdentifierSleepAnalysis":
                out.setdefault("sleep", []).append({"start_time": _iso(start), "end_time": _iso(end), "stage": SLEEP.get(_cat(s), _cat(s)),
                                                    "origin": _origin(src), "metadata": {"id": s.get("uuid")}})
            elif t == "HKCategoryTypeIdentifierMenstrualFlow":
                out.setdefault("menstruation_flow", []).append({"start_time": _iso(start), "flow": FLOW.get(_cat(s), _cat(s)), "flow_n": _cat(s) if isinstance(_cat(s), int) else None, "origin": _origin(src),
                                                                "metadata": {"id": s.get("uuid")}})
            elif t == "HKWorkoutTypeIdentifier":
                w = s.get("workout") or {}
                out["exercise"].append({"start_time": _iso(start), "end_time": _iso(end), "type": _snake(w.get("activityType")),
                                        "duration_seconds": w.get("durationSeconds") or (end - start) / 1000,
                                        "title": w.get("brandName"), "metadata": {"data_origin": src.get("bundleId") or src.get("name")}})
    return out


# Conduit manda la fase del sueño por su nombre (category.valueName), no por el número
CAT_NAME = {"inbed": 0, "asleep": 1, "asleepunspecified": 1, "awake": 2, "asleepcore": 3, "asleepdeep": 4, "asleeprem": 5,
            "unspecified": 1, "light": 2, "medium": 3, "heavy": 4, "none": 5}  # (las cinco últimas: flujo de la regla)


def _cat(s):
    c = s.get("category") if isinstance(s.get("category"), dict) else {}
    if s.get("value") is None and c.get("value") is None and c.get("valueName"):
        return CAT_NAME.get(str(c["valueName"]).replace("_", "").lower(), c["valueName"])
    v = s.get("value", c.get("value") if c else s.get("category"))
    try:
        return int(v)
    except (TypeError, ValueError):
        return v


def _is_phone(src):
    """El propio iPhone (no el reloj ni otra app): sus pasos solo cuentan en las horas sin pasos del reloj.
    Las apps de otros relojes (Mi Fitness, Zepp Life…) también dicen «iPhone» (es donde están instaladas), pero sus pasos
    son los del reloj: solo es el iPhone lo que escribe el propio Apple Salud (com.apple.health.<aparato>)."""
    return str(src.get("productType") or "").lower().startswith("iphone") and str(src.get("bundleId") or "").startswith("com.apple.health")


def _origin(src):
    """com.apple.health.<id del aparato> (iPhone / Apple Watch) o el bundle de la app (HM.wristband = Zepp…)."""
    return str(src.get("bundleId") or src.get("name") or "")[:60]


def counts(hc):
    return {k: len(v) for k, v in hc.items() if isinstance(v, list) and v}
