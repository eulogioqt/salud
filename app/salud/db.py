"""Conexión SQLite, migraciones y transacciones.

La base de datos (data/salud.db) es la única fuente de verdad. La usan tanto
el servidor web como la CLI que Claude ejecuta desde el chat.

Notas de robustez:
- journal_mode=TRUNCATE: no borra el fichero -journal (la carpeta montada en
  Cowork no permite borrar ficheros) y funciona igual en Windows.
- Nunca WAL: no es seguro cuando dos máquinas (Windows y la VM de Cowork)
  acceden al mismo fichero.
- Las migraciones solo añaden; nunca eliminan datos históricos.
"""
from __future__ import annotations

import json
import os
import sqlite3
from contextlib import contextmanager
from datetime import datetime, date, timedelta

APP_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
ROOT_DIR = os.path.dirname(APP_DIR)
DATA_DIR = os.path.join(ROOT_DIR, "data")
BACKUP_DIR = os.path.join(ROOT_DIR, "backups")
EXPORT_DIR = os.path.join(ROOT_DIR, "exportaciones")
DEFAULT_DB = os.path.join(DATA_DIR, "salud.db")


def now_local() -> datetime:
    """Hora local de Madrid (fallback: hora local del sistema). SALUD_AHORA=AAAA-MM-DDTHH:MM la fija (solo para pruebas)."""
    if os.environ.get("SALUD_AHORA"):
        return datetime.fromisoformat(os.environ["SALUD_AHORA"])
    try:
        from zoneinfo import ZoneInfo  # type: ignore
        return datetime.now(ZoneInfo("Europe/Madrid")).replace(tzinfo=None)
    except Exception:
        return datetime.now()


def today() -> str:
    return now_local().date().isoformat()


def ts() -> str:
    return now_local().replace(microsecond=0).isoformat(sep=" ")


def parse_date(s: str) -> date:
    return datetime.strptime(s, "%Y-%m-%d").date()


def shift(d: str, days: int) -> str:
    return (parse_date(d) + timedelta(days=days)).isoformat()


MIGRATIONS = [
    # v1 — esquema inicial
    """
    CREATE TABLE meta(key TEXT PRIMARY KEY, value TEXT);
    CREATE TABLE settings(key TEXT PRIMARY KEY, value TEXT, note TEXT, updated_at TEXT);
    CREATE TABLE targets(
        id INTEGER PRIMARY KEY,
        valid_from TEXT NOT NULL UNIQUE,
        kcal REAL, protein_g REAL, fat_min_g REAL, fat_max_g REAL,
        provisional INTEGER NOT NULL DEFAULT 1,
        note TEXT, created_at TEXT
    );
    CREATE TABLE foods(
        id INTEGER PRIMARY KEY,
        code TEXT UNIQUE,
        name TEXT NOT NULL,
        original_name TEXT, previous_name TEXT,
        kind TEXT NOT NULL DEFAULT 'producto' CHECK(kind IN ('producto','receta')),
        category TEXT, brand TEXT,
        status TEXT NOT NULL DEFAULT 'historico'
            CHECK(status IN ('etiqueta','historico','provisional','pendiente','estimacion')),
        source TEXT, notes TEXT, import_note TEXT, historical_text TEXT,
        favorite INTEGER NOT NULL DEFAULT 0,
        hidden INTEGER NOT NULL DEFAULT 0,
        deleted INTEGER NOT NULL DEFAULT 0,
        image TEXT,
        recipe_servings REAL, recipe_cooked_weight_g REAL,
        created_at TEXT, updated_at TEXT
    );
    CREATE TABLE portions(
        id INTEGER PRIMARY KEY,
        food_id INTEGER NOT NULL REFERENCES foods(id),
        label TEXT NOT NULL,
        amount REAL, unit TEXT CHECK(unit IN ('g','ml','ud') OR unit IS NULL),
        kcal REAL, protein_g REAL, carbs_g REAL, fat_g REAL,
        quality TEXT NOT NULL DEFAULT 'historico',
        source_type TEXT, note TEXT,
        is_default INTEGER NOT NULL DEFAULT 0,
        sort INTEGER NOT NULL DEFAULT 0,
        deleted INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE recipe_items(
        id INTEGER PRIMARY KEY,
        recipe_id INTEGER NOT NULL REFERENCES foods(id),
        food_id INTEGER NOT NULL REFERENCES foods(id),
        unit_key TEXT NOT NULL, quantity REAL NOT NULL,
        note TEXT, sort INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE templates(
        id INTEGER PRIMARY KEY,
        name TEXT NOT NULL, meal TEXT, notes TEXT,
        favorite INTEGER NOT NULL DEFAULT 1,
        hidden INTEGER NOT NULL DEFAULT 0,
        deleted INTEGER NOT NULL DEFAULT 0,
        created_at TEXT, updated_at TEXT
    );
    CREATE TABLE template_items(
        id INTEGER PRIMARY KEY,
        template_id INTEGER NOT NULL REFERENCES templates(id),
        food_id INTEGER NOT NULL REFERENCES foods(id),
        unit_key TEXT NOT NULL, quantity REAL NOT NULL,
        sort INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE days(
        date TEXT PRIMARY KEY,
        status TEXT NOT NULL DEFAULT 'abierto' CHECK(status IN ('abierto','cerrado')),
        weight_kg REAL, weight_time TEXT,
        steps INTEGER, neat_kcal REAL, rest_day INTEGER,
        notes TEXT, hunger INTEGER, energy INTEGER,
        closed_at TEXT, created_at TEXT, updated_at TEXT
    );
    CREATE TABLE entries(
        id INTEGER PRIMARY KEY,
        date TEXT NOT NULL,
        meal TEXT NOT NULL CHECK(meal IN ('desayuno','almuerzo','merienda','cena','otro')),
        time TEXT, sort INTEGER NOT NULL DEFAULT 0,
        food_id INTEGER REFERENCES foods(id),
        template_id INTEGER REFERENCES templates(id),
        name TEXT NOT NULL,
        kind TEXT NOT NULL CHECK(kind IN ('producto','receta','estimacion')),
        unit_key TEXT, unit_label TEXT, quantity REAL, factor REAL,
        kcal REAL, protein_g REAL, carbs_g REAL, fat_g REAL,
        missing TEXT NOT NULL DEFAULT '[]',
        kcal_min REAL, kcal_max REAL,
        quality TEXT NOT NULL,
        note TEXT, snapshot TEXT,
        created_at TEXT, updated_at TEXT, deleted_at TEXT
    );
    CREATE INDEX idx_entries_date ON entries(date);
    CREATE TABLE activities(
        id INTEGER PRIMARY KEY,
        date TEXT NOT NULL,
        type TEXT NOT NULL,
        description TEXT,
        minutes REAL, intensity TEXT,
        kcal_net REAL, kcal_source TEXT NOT NULL DEFAULT 'estimado',
        steps_in_activity INTEGER,
        created_at TEXT, updated_at TEXT, deleted_at TEXT
    );
    CREATE INDEX idx_activities_date ON activities(date);
    CREATE TABLE closures(
        id INTEGER PRIMARY KEY,
        date TEXT NOT NULL, version INTEGER NOT NULL,
        closed_at TEXT NOT NULL, forced INTEGER NOT NULL DEFAULT 0,
        warnings TEXT, summary TEXT,
        reopened_at TEXT, reopen_reason TEXT
    );
    CREATE INDEX idx_closures_date ON closures(date);
    CREATE TABLE events(
        id INTEGER PRIMARY KEY,
        ts TEXT NOT NULL, source TEXT, action TEXT NOT NULL,
        date TEXT, ref TEXT, payload TEXT
    );
    """,
    # v2 — entrenos (estilo Hevy) y báscula
    """
    CREATE TABLE workouts(
        id INTEGER PRIMARY KEY,
        date TEXT NOT NULL, start_time TEXT,
        title TEXT NOT NULL,
        duration_min REAL,
        activity_type TEXT NOT NULL DEFAULT 'fuerza',
        intensity TEXT NOT NULL DEFAULT 'normal',
        hevy_volume_kg REAL,
        notes TEXT, source TEXT NOT NULL DEFAULT 'hevy',
        activity_id INTEGER REFERENCES activities(id),
        created_at TEXT, updated_at TEXT, deleted_at TEXT
    );
    CREATE INDEX idx_workouts_date ON workouts(date);
    CREATE TABLE workout_exercises(
        id INTEGER PRIMARY KEY,
        workout_id INTEGER NOT NULL REFERENCES workouts(id),
        sort INTEGER NOT NULL DEFAULT 0,
        name TEXT NOT NULL,
        kind TEXT NOT NULL DEFAULT 'peso' CHECK(kind IN ('peso','lastre','corporal','asistido','cardio','tiempo')),
        notes TEXT, superset INTEGER
    );
    CREATE INDEX idx_wex_workout ON workout_exercises(workout_id);
    CREATE TABLE workout_sets(
        id INTEGER PRIMARY KEY,
        exercise_id INTEGER NOT NULL REFERENCES workout_exercises(id),
        idx INTEGER NOT NULL DEFAULT 0,
        type TEXT NOT NULL DEFAULT 'normal' CHECK(type IN ('normal','calentamiento','fallo','drop')),
        weight_kg REAL, reps INTEGER, distance_m REAL, seconds REAL, rpe REAL
    );
    CREATE INDEX idx_wset_ex ON workout_sets(exercise_id);
    CREATE TABLE body_metrics(
        id INTEGER PRIMARY KEY,
        date TEXT NOT NULL, time TEXT,
        weight_kg REAL, bmi REAL, fat_pct REAL, fat_kg REAL, muscle_kg REAL, muscle_pct REAL, skeletal_muscle_kg REAL,
        lean_kg REAL, water_pct REAL, water_kg REAL, protein_pct REAL, protein_kg REAL, bone_kg REAL, bone_pct REAL,
        visceral_fat REAL, bmr_kcal REAL, body_age REAL, whr REAL, heart_rate REAL, body_score REAL,
        notes TEXT, source TEXT NOT NULL DEFAULT 'xiaomi',
        created_at TEXT, deleted_at TEXT
    );
    CREATE INDEX idx_body_date ON body_metrics(date);
    """,
    # v3 — revisión de catálogo, origen de foto, sincronización con Hevy
    """
    ALTER TABLE foods ADD COLUMN reviewed INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE foods ADD COLUMN image_source TEXT;
    ALTER TABLE templates ADD COLUMN reviewed INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE workouts ADD COLUMN hevy_id TEXT;
    CREATE UNIQUE INDEX idx_workouts_hevy ON workouts(hevy_id);
    CREATE TABLE hevy_templates(
        id TEXT PRIMARY KEY, title TEXT, type TEXT, primary_muscle TEXT, is_custom INTEGER, fetched_at TEXT
    );
    """,
    # v4 — unidad por defecto (productos por unidad vs por peso) y foto de comidas habituales
    """
    ALTER TABLE foods ADD COLUMN default_unit TEXT;
    ALTER TABLE templates ADD COLUMN image TEXT;
    ALTER TABLE templates ADD COLUMN image_source TEXT;
    """,
    # v5 — ajustes por ejercicio (peso de la máquina, polea que pesa la mitad, a un brazo)
    """
    CREATE TABLE exercise_settings (
        name_key TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        equipment TEXT,
        machine_kg REAL,
        load_ratio REAL,
        unilateral INTEGER,
        notes TEXT,
        updated_at TEXT
    );
    """,
    # v6 — notas por usuario (contexto personal para Claude: objetivos, perfil, forma de uso)
    """
    CREATE TABLE notes (
        key TEXT PRIMARY KEY,
        body TEXT NOT NULL,
        updated_at TEXT
    );
    """,
    # v7 — tabla de Strength Level elegida para cada ejercicio (su «slug», p. ej. «weighted-pull-ups»)
    """
    ALTER TABLE exercise_settings ADD COLUMN sl_slug TEXT;
    """,
    # v8 — objetivo según el gasto: kcal = gasto estimado del día ± diferencia; proteína por kg y grasa en % de las kcal
    """
    ALTER TABLE targets ADD COLUMN mode TEXT NOT NULL DEFAULT 'fijo';
    ALTER TABLE targets ADD COLUMN kcal_offset REAL;
    ALTER TABLE targets ADD COLUMN protein_per_kg REAL;
    ALTER TABLE targets ADD COLUMN fat_min_pct REAL;
    ALTER TABLE targets ADD COLUMN fat_max_pct REAL;
    """,
    # v9 — pasos automáticos (Health Connect / Salud de Apple): tramos con su hora local; el día guarda la suma
    """
    CREATE TABLE step_buckets(start TEXT PRIMARY KEY, end TEXT, steps INTEGER NOT NULL, received_at TEXT);
    ALTER TABLE days ADD COLUMN steps_auto INTEGER NOT NULL DEFAULT 0;
    """,
    # v10 — unir ejercicios: un nombre de Hevy que es el mismo ejercicio que otro (misma máquina con otro nombre)
    """
    ALTER TABLE exercise_settings ADD COLUMN same_as TEXT;
    """,
    # v11 — dominadas/fondos asistidos (con banda o máquina) que se importaron como «con lastre»: el peso es asistencia (negativo)
    """
    UPDATE workout_sets SET weight_kg = -ABS(weight_kg) WHERE weight_kg IS NOT NULL AND exercise_id IN (SELECT id FROM workout_exercises
      WHERE kind='lastre' AND (lower(name) LIKE '%asistid%' OR lower(name) LIKE '%assist%' OR lower(name) LIKE '%banda%' OR lower(name) LIKE '%(band)%'));
    UPDATE workout_exercises SET kind='asistido' WHERE kind='lastre' AND (lower(name) LIKE '%asistid%' OR lower(name) LIKE '%assist%' OR lower(name) LIKE '%banda%' OR lower(name) LIKE '%(band)%');
    """,
    # v12 — sesiones de ejercicio que llegan del móvil (Health Connect): solo de cuándo a cuándo, para saber si ha entrenado
    """
    CREATE TABLE hc_sessions(start TEXT PRIMARY KEY, end TEXT, type TEXT, duration_s INTEGER, received_at TEXT);
    """,
    # v13 — título y app de origen de cada sesión (Hevy manda el nombre del entreno)
    """
    ALTER TABLE hc_sessions ADD COLUMN title TEXT;
    ALTER TABLE hc_sessions ADD COLUMN origin TEXT;
    """,
    # v14 — comidas habituales favoritas: la columna existía (por defecto 1) pero no se usaba; empiezan todas sin marcar
    """
    UPDATE templates SET favorite = 0;
    """,
    # v15 — subidas de rango (Strength Level) calculadas en el servidor y guardadas con cada entreno
    """
    CREATE TABLE rank_ups(id INTEGER PRIMARY KEY, workout_id INTEGER NOT NULL, ex_key TEXT, name TEXT, from_idx INTEGER, to_idx INTEGER);
    CREATE INDEX rank_ups_w ON rank_ups(workout_id);
    """,
    # v16 — cantidad estimada (a ojo, sin pesar) en cada entrada; los valores ya llevan su calidad (quality)
    """
    ALTER TABLE entries ADD COLUMN qty_est INTEGER NOT NULL DEFAULT 0;
    """,
    # v17 — días de fiesta y cuándo se toma cada suplemento (cada día, días de la semana, de fiesta, de entreno o cuando lo apunte),
    # con hora y aviso opcionales y ciclo (p. ej. la píldora: 21 días + 7 de descanso)
    """
    ALTER TABLE days ADD COLUMN party INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE foods ADD COLUMN supp_when TEXT;
    ALTER TABLE foods ADD COLUMN supp_days TEXT;
    ALTER TABLE foods ADD COLUMN supp_time TEXT;
    ALTER TABLE foods ADD COLUMN supp_notify INTEGER NOT NULL DEFAULT 1;
    ALTER TABLE foods ADD COLUMN supp_cycle TEXT;
    ALTER TABLE foods ADD COLUMN supp_cycle_start TEXT;
    ALTER TABLE foods ADD COLUMN supp_key TEXT;
    """,
    # v18 — sin «por revisar»: lo que crea el agente se usa directamente (se revisa por la fuente de los valores)
    """
    UPDATE foods SET reviewed=1 WHERE reviewed=0;
    UPDATE templates SET reviewed=1 WHERE reviewed=0;
    DELETE FROM settings WHERE key='revisar_agente';
    """,
    # v19 — los valores son de la etiqueta (a mano o de Open Food Facts) o estimados; nada de «histórico», «provisional» ni «pendiente»
    """
    UPDATE foods SET status='etiqueta' WHERE status<>'etiqueta' AND kind='producto'
        AND (source LIKE 'Open Food Facts%' OR source LIKE 'Etiqueta%' OR source LIKE 'Catálogo%')
        AND EXISTS(SELECT 1 FROM portions p WHERE p.food_id=foods.id AND p.deleted=0 AND p.kcal IS NOT NULL);
    UPDATE foods SET status='estimacion' WHERE status IN ('historico','provisional','pendiente');
    UPDATE portions SET quality=CASE WHEN (SELECT f.status FROM foods f WHERE f.id=portions.food_id)='etiqueta'
        AND (unit IN ('g','ml') OR (SELECT f.source FROM foods f WHERE f.id=portions.food_id) LIKE 'Catálogo%') THEN 'etiqueta' ELSE 'estimacion' END
        WHERE quality IN ('historico','provisional','pendiente');
    UPDATE entries SET quality=CASE WHEN food_id IS NOT NULL AND (SELECT f.status FROM foods f WHERE f.id=entries.food_id)='etiqueta' THEN 'etiqueta' ELSE 'estimacion' END
        WHERE quality IN ('historico','provisional','pendiente');
    """,
    # v20 — recetas y comidas habituales son lo mismo («Receta»): una lista de alimentos que se apuntan por separado,
    # con las raciones que salen (al añadir se elige cuántas). Las recetas de antes pasan a ser de estas y se ocultan
    # (lo ya apuntado con ellas sigue igual).
    """
    ALTER TABLE templates ADD COLUMN servings REAL;
    ALTER TABLE templates ADD COLUMN from_recipe INTEGER;
    INSERT INTO templates(name,notes,favorite,servings,image,image_source,reviewed,created_at,updated_at,from_recipe)
        SELECT name,notes,favorite,recipe_servings,image,image_source,1,created_at,updated_at,id FROM foods WHERE kind='receta' AND deleted=0;
    INSERT INTO template_items(template_id,food_id,unit_key,quantity,sort)
        SELECT t.id, ri.food_id, ri.unit_key, ri.quantity, ri.sort FROM recipe_items ri JOIN templates t ON t.from_recipe=ri.recipe_id;
    UPDATE foods SET hidden=1 WHERE kind='receta' AND deleted=0;
    """,
    # v21 — pasos por origen (iPhone y pulsera escriben los mismos pasos en Apple Salud: por cada hora cuenta el que más
    # tenga, no la suma) y métricas del reloj (pulsaciones, sueño, SpO2, HRV, kcal del reloj…) tal como llegan
    """
    CREATE TABLE step_buckets_v21(start TEXT NOT NULL, end TEXT, steps INTEGER NOT NULL, received_at TEXT,
        origin TEXT NOT NULL DEFAULT '', PRIMARY KEY(start, origin));
    INSERT INTO step_buckets_v21(start, end, steps, received_at) SELECT start, end, steps, received_at FROM step_buckets;
    DROP TABLE step_buckets;
    ALTER TABLE step_buckets_v21 RENAME TO step_buckets;
    CREATE VIEW steps_v AS
        WITH h AS (SELECT substr(start,1,13) AS hr, origin AS o, SUM(steps) AS n FROM step_buckets GROUP BY hr, origin),
             w AS (SELECT hr, o FROM h h1 WHERE n=(SELECT MAX(n) FROM h h2 WHERE h2.hr=h1.hr) GROUP BY hr)
        SELECT b.start, b.end, b.steps, b.received_at, b.origin FROM step_buckets b
        JOIN w ON substr(b.start,1,13)=w.hr AND b.origin=w.o;
    CREATE TABLE metric_samples(
        key TEXT PRIMARY KEY, kind TEXT NOT NULL, start TEXT NOT NULL, end TEXT,
        value REAL, vmin REAL, vmax REAL, origin TEXT, data TEXT, received_at TEXT);
    CREATE INDEX idx_metric_kind_start ON metric_samples(kind, start);
    """,
    # v22 — peso de la receta ya cocinada (opcional): para apuntar lo que te sirves en gramos
    """
    ALTER TABLE templates ADD COLUMN cooked_g REAL;
    """,
    # v23 — prioridad de cada origen de pasos (1 = reloj/pulsera, 2 = móvil: por cada hora manda el de menor número que tenga
    # pasos) y entrenos detectados gestionables uno a uno (descartar, asociar a un entreno, importar) sin borrar lo recibido
    """
    ALTER TABLE step_buckets ADD COLUMN prio INTEGER NOT NULL DEFAULT 1;
    DROP VIEW steps_v;
    CREATE VIEW steps_v AS
        WITH h AS (SELECT substr(start,1,13) AS hr, origin AS o, MIN(prio) AS p, SUM(steps) AS n FROM step_buckets GROUP BY hr, origin),
             w AS (SELECT hr, o FROM h h1 WHERE h1.n > 0 AND NOT EXISTS (SELECT 1 FROM h h2 WHERE h2.hr=h1.hr AND h2.n > 0 AND
                     (h2.p < h1.p OR (h2.p = h1.p AND (h2.n > h1.n OR (h2.n = h1.n AND h2.o < h1.o)))))
                   UNION SELECT hr, MIN(o) FROM h GROUP BY hr HAVING MAX(n) = 0)
        SELECT b.start, b.end, b.steps, b.received_at, b.origin FROM step_buckets b
        JOIN w ON substr(b.start,1,13)=w.hr AND b.origin=w.o;
    ALTER TABLE hc_sessions ADD COLUMN ext_id TEXT;
    ALTER TABLE hc_sessions ADD COLUMN status TEXT;
    ALTER TABLE hc_sessions ADD COLUMN workout_id INTEGER;
    ALTER TABLE hc_sessions ADD COLUMN resolved_at TEXT;
    ALTER TABLE hc_sessions ADD COLUMN data TEXT;
    """,
    # v24 — avisos al móvil (Web Push): dispositivos suscritos y avisos ya mandados (para no repetirlos)
    """
    CREATE TABLE push_subs(endpoint TEXT PRIMARY KEY, p256dh TEXT NOT NULL, auth TEXT NOT NULL, ua TEXT, created_at TEXT);
    CREATE TABLE push_log(key TEXT PRIMARY KEY, ts TEXT);
    """,
    # v25 — alcohol (% vol de cada bebida y gramos de las comidas a mano) y ciclo (lo apuntado cada día)
    """
    ALTER TABLE foods ADD COLUMN alcohol_pct REAL;
    ALTER TABLE entries ADD COLUMN alcohol_g REAL;
    CREATE TABLE cycle_days(date TEXT PRIMARY KEY, flow TEXT, symptoms TEXT, mood TEXT, sex TEXT, test TEXT, note TEXT, updated_at TEXT);
    """,
    # v26 — foto en lo apuntado a mano, el código de barras anterior de un producto (por si se quiere recuperar)
    # y el día a día que se sugirió al cerrar cada día (para ver luego qué se sugirió y qué se eligió)
    """
    ALTER TABLE entries ADD COLUMN image TEXT;
    ALTER TABLE foods ADD COLUMN old_code TEXT;
    ALTER TABLE days ADD COLUMN neat_hint TEXT;
    """,
    # v27 — pasos: en cada hora cuenta el origen que MÁS pasos tenga (el reloj o el móvil), no siempre el reloj. Mi Fitness
    # pasa a Apple Salud solo parte de sus pasos (horas sueltas): con «manda el reloj» salía la mitad de lo andado. Nunca
    # se suman los dos (cuentan los mismos pasos); con empate, el reloj.
    """
    DROP VIEW steps_v;
    CREATE VIEW steps_v AS
        WITH h AS (SELECT substr(start,1,13) AS hr, origin AS o, MIN(prio) AS p, SUM(steps) AS n FROM step_buckets GROUP BY hr, origin),
             w AS (SELECT hr, o FROM h h1 WHERE h1.n > 0 AND NOT EXISTS (SELECT 1 FROM h h2 WHERE h2.hr=h1.hr AND h2.n > 0 AND
                     (h2.n > h1.n OR (h2.n = h1.n AND (h2.p < h1.p OR (h2.p = h1.p AND h2.o < h1.o)))))
                   UNION SELECT hr, MIN(o) FROM h GROUP BY hr HAVING MAX(n) = 0)
        SELECT b.start, b.end, b.steps, b.received_at, b.origin FROM step_buckets b
        JOIN w ON substr(b.start,1,13)=w.hr AND b.origin=w.o;
    """,
]


class ClosedDayError(Exception):
    pass


class NotFound(Exception):
    pass


class ValidationError(Exception):
    pass


def connect(path: str | None = None) -> sqlite3.Connection:
    path = path or os.environ.get("SALUD_DB") or DEFAULT_DB
    os.makedirs(os.path.dirname(path), exist_ok=True)
    conn = sqlite3.connect(path, timeout=15, isolation_level=None, check_same_thread=False)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode=TRUNCATE")
    conn.execute("PRAGMA synchronous=FULL")
    conn.execute("PRAGMA foreign_keys=ON")
    conn.execute("PRAGMA busy_timeout=15000")
    migrate(conn)
    return conn


def schema_version(conn) -> int:
    try:
        r = conn.execute("SELECT value FROM meta WHERE key='schema_version'").fetchone()
        return int(r[0]) if r else 0
    except sqlite3.OperationalError:
        return 0


def migrate(conn):
    v = schema_version(conn)
    if v >= len(MIGRATIONS):
        return
    conn.execute("BEGIN IMMEDIATE")
    try:
        v = schema_version(conn)
        for i in range(v, len(MIGRATIONS)):
            for stmt in [s.strip() for s in MIGRATIONS[i].split(";") if s.strip()]:
                conn.execute(stmt)
            conn.execute("INSERT OR REPLACE INTO meta(key,value) VALUES('schema_version',?)", (str(i + 1),))
        conn.execute("INSERT OR IGNORE INTO meta(key,value) VALUES('rev','0')")
        conn.execute("COMMIT")
    except Exception:
        conn.execute("ROLLBACK")
        raise


def rev(conn) -> int:
    r = conn.execute("SELECT value FROM meta WHERE key='rev'").fetchone()
    return int(r[0]) if r else 0


@contextmanager
def tx(conn, action: str, source: str = "web", date_: str | None = None, ref=None, payload=None):
    """Transacción atómica que registra el evento y sube la revisión."""
    conn.execute("BEGIN IMMEDIATE")
    try:
        yield
        conn.execute(
            "INSERT INTO events(ts,source,action,date,ref,payload) VALUES(?,?,?,?,?,?)",
            (ts(), source, action, date_, None if ref is None else str(ref),
             None if payload is None else json.dumps(payload, ensure_ascii=False, default=str)),
        )
        conn.execute("UPDATE meta SET value=CAST(value AS INTEGER)+1 WHERE key='rev'")
        conn.execute("COMMIT")
    except Exception:
        conn.execute("ROLLBACK")
        raise


def row(r):
    return None if r is None else {k: r[k] for k in r.keys()}


def rows(rs):
    return [row(r) for r in rs]
