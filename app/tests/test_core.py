"""Pruebas del núcleo. Ejecutar:  python -m unittest discover -s app/tests -v
Usan una base de datos temporal: nunca tocan data/salud.db."""
import json
import os
import sys
import tempfile
import unittest
import zipfile
import io

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from salud import core  # noqa: E402
from salud import nutrition as N  # noqa: E402
from salud.api import ApiError, dispatch  # noqa: E402
from salud.db import ClosedDayError, connect  # noqa: E402
from salud.importer import init_db  # noqa: E402

D1, D2 = "2026-11-09", "2026-11-10"


class Base(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.conn = connect(os.path.join(self.tmp.name, "t.db"))
        init_db(self.conn)
        core.update_settings(self.conn, {"sexo": "H", "altura_cm": "185", "edad": "23", "peso_estimado_kg": "81.5"}, "test")

    def tearDown(self):
        self.conn.close()
        self.tmp.cleanup()

    def food(self, ref):
        return core.find_food(self.conn, ref)

    def add(self, ref, qty, unit, d=D1, meal="almuerzo"):
        return core.add_entry(self.conn, {"date": d, "meal": meal, "food_id": self.food(ref)["id"],
                                          "unit_key": unit, "quantity": qty})

    def portion(self, ref, label):
        return next(p for p in N.get_portions(self.conn, self.food(ref)["id"]) if p["label"] == label)


class TestImport(Base):
    def test_34_entries_and_idempotent(self):
        self.assertEqual(self.conn.execute("SELECT COUNT(*) FROM foods").fetchone()[0], 34)
        self.assertEqual(init_db(self.conn), 0)
        self.assertEqual(self.conn.execute("SELECT COUNT(*) FROM foods").fetchone()[0], 34)
        self.assertIsNone(self.conn.execute("SELECT 1 FROM foods WHERE code='alimento_35'").fetchone())

    def test_nulls_are_unknown_not_zero(self):
        p = self.portion("alimento_01", "30 g (1 scoop)")
        self.assertIsNone(p["kcal"]); self.assertIsNone(p["protein_g"])
        self.assertEqual(self.food("alimento_01")["status"], "pendiente")
        self.assertEqual(self.food("alimento_08")["status"], "pendiente")
        self.assertEqual(self.food("alimento_04")["status"], "provisional")
        s = self.portion("alimento_20", "100 g")
        self.assertEqual(s["kcal"], 421); self.assertIsNone(s["carbs_g"]); self.assertIsNone(s["fat_g"])
        self.assertEqual(self.portion("alimento_27", "ración bebida")["kcal"], 0)

    def test_original_data_preserved(self):
        f = self.food("alimento_04")
        self.assertIn("Blue Chameleon", f["original_name"]); self.assertEqual(f["previous_name"], "Powerking")
        self.assertEqual(self.portion("alimento_04", "250 ml lata clásica")["source_type"], "external_provisional")
        self.assertEqual(len(N.get_portions(self.conn, self.food("alimento_18")["id"])), 0)


class TestCalc(Base):
    def test_grams(self):
        e = self.add("avena", 60, "g")
        self.assertAlmostEqual(e["kcal"], 374 * 0.6); self.assertAlmostEqual(e["protein_g"], 13.5 * 0.6)
        self.assertEqual(e["missing"], [])

    def test_portion_and_label_energy_preserved(self):
        e = self.add("alimento_23", 1, "p:%d" % self.portion("alimento_23", "pack 140 g")["id"])
        self.assertEqual(e["kcal"], 150)  # kcal de etiqueta, no 4P+4C+9G

    def test_partial_macros(self):
        e = self.add("miel", 21, "g", meal="desayuno")
        self.assertIn("protein_g", e["missing"]); self.assertIsNone(e["protein_g"])
        self.add("avena", 100, "g", meal="desayuno")
        st = core.day_state(self.conn, D1)
        self.assertIn("protein_g", st["totals"]["missing"])
        self.assertAlmostEqual(st["totals"]["protein_g"], 13.5)  # mínimo conocido, no 0 añadido en silencio
        self.assertAlmostEqual(st["totals"]["kcal"], 374 + 64, places=0)

    def test_pending_food_logs_unknown(self):
        e = self.add("alimento_01", 1, "p:%d" % self.portion("alimento_01", "30 g (1 scoop)")["id"])
        self.assertEqual(set(e["missing"]), set(N.FIELDS)); self.assertEqual(e["quality"], "pendiente")

    def test_change_quantity(self):
        e = self.add("avena", 60, "g")
        e2 = core.update_entry(self.conn, e["id"], {"quantity": 80})
        self.assertAlmostEqual(e2["kcal"], 374 * 0.8)
        self.assertAlmostEqual(core.day_state(self.conn, D1)["totals"]["kcal"], round(374 * 0.8))

    def test_soft_delete_restore(self):
        e = self.add("avena", 100, "g")
        core.delete_entry(self.conn, e["id"])
        self.assertEqual(core.day_state(self.conn, D1)["totals"]["kcal"], 0)
        core.restore_entry(self.conn, e["id"])
        self.assertEqual(core.day_state(self.conn, D1)["totals"]["kcal"], 374)

    def test_estimate(self):
        e = core.add_estimate(self.conn, {"date": D1, "meal": "cena", "name": "Menú del día", "kcal": 900,
                                          "protein_g": 40, "kcal_min": 750, "kcal_max": 1100})
        self.assertEqual(e["kind"], "estimacion"); self.assertEqual(e["quality"], "estimacion")
        self.assertEqual(set(e["missing"]), {"carbs_g", "fat_g"})


class TestRecipes(Base):
    def make_recipe(self):
        arroz = self.food("arroz en bolsa")
        soja = self.food("soja")
        return core.create_recipe_food(self.conn, {"name": "Arroz con soja", "recipe_servings": 2, "items": [
            {"food_id": arroz["id"], "unit_key": "p:%d" % self.portion("arroz en bolsa", "bolsa habitual 167 g")["id"], "quantity": 2},
            {"food_id": soja["id"], "unit_key": "g", "quantity": 80}]})

    def test_recipe_math(self):
        r = self.make_recipe()
        rac = next(u for u in r["units"] if u["key"] == "rac")
        self.assertAlmostEqual(rac["per"]["kcal"], (500 + 361 * 0.8) / 2, places=3)
        self.assertAlmostEqual(rac["per"]["protein_g"], (10 + 40) / 2, places=3)

    def test_recipe_edit_does_not_touch_closed_days(self):
        r = self.make_recipe()
        e1 = self.add(r["id"], 1, "rac", d=D1)
        core.update_day(self.conn, D1, {"neat_kcal": 150})
        core.close_day(self.conn, D1, force=True)
        e2 = self.add(r["id"], 1, "rac", d=D2)
        items = r["items"]
        new_items = [{"food_id": items[0]["food_id"], "unit_key": items[0]["unit_key"], "quantity": 1},
                     {"food_id": items[1]["food_id"], "unit_key": "g", "quantity": 80}]
        core.update_food(self.conn, r["id"], {"items": new_items})
        self.assertAlmostEqual(core.get_entry(self.conn, e1["id"])["kcal"], e1["kcal"])  # cerrado: intacto
        self.assertAlmostEqual(core.get_entry(self.conn, e2["id"])["kcal"], (250 + 361 * 0.8) / 2, places=3)
        self.assertEqual(json.loads(core.get_entry(self.conn, e1["id"])["snapshot"])["ingredients"][0]["quantity"], 2)

    def test_label_update_is_retroactive(self):  # poner la etiqueta corrige también los días cerrados
        hsn = self.food("alimento_01")
        pid = self.portion("alimento_01", "30 g (1 scoop)")["id"]
        e1 = self.add(hsn["id"], 1, "p:%d" % pid, d=D1)
        core.update_day(self.conn, D1, {"neat_kcal": 150})
        core.close_day(self.conn, D1, force=True)
        e2 = self.add(hsn["id"], 1, "p:%d" % pid, d=D2)
        core.update_food(self.conn, hsn["id"], {"status": "etiqueta", "portions": [
            {"id": pid, "label": "30 g (1 scoop)", "amount": 30, "unit": "g", "kcal": 115, "protein_g": 23,
             "carbs_g": 2, "fat_g": 1.5, "quality": "etiqueta"}]})
        self.assertEqual(core.get_entry(self.conn, e1["id"])["kcal"], 115)
        self.assertEqual(core.get_entry(self.conn, e1["id"])["quality"], "etiqueta")
        self.assertEqual(core.get_entry(self.conn, e2["id"])["kcal"], 115)

    def test_template_apply_with_override(self):
        av, mi = self.food("avena"), self.food("miel")
        t = core.create_template(self.conn, {"name": "Batido habitual", "meal": "desayuno", "items": [
            {"food_id": av["id"], "unit_key": "g", "quantity": 50},
            {"food_id": mi["id"], "unit_key": "p:%d" % self.portion("miel", "21 g")["id"], "quantity": 1}]})
        it_av = t["items"][0]["id"]
        r = core.apply_template(self.conn, t["id"], {"date": D1, "items": [{"id": it_av, "quantity": 60}]})
        es = core.day_entries(self.conn, D1)
        self.assertEqual(len(r["entry_ids"]), 2)
        self.assertEqual(es[0]["meal"], "desayuno"); self.assertAlmostEqual(es[0]["kcal"], 374 * 0.6)
        self.assertEqual(core.get_template(self.conn, t["id"])["items"][0]["quantity"], 50)  # plantilla intacta

    def test_habitual_de_un_solo_alimento_no(self):
        from salud.db import ValidationError
        av = self.food("avena")
        with self.assertRaises(ValidationError):
            core.create_template(self.conn, {"name": "Barrita", "items": [{"food_id": av["id"], "unit_key": "g", "quantity": 23}]})

    def test_por_unidad_al_crear_y_editar(self):
        f = core.create_food(self.conn, {"name": "Barritas X", "status": "etiqueta", "portions": [
            {"label": "100 g", "amount": 100, "unit": "g", "kcal": 400, "protein_g": 6, "carbs_g": 60, "fat_g": 14, "quality": "etiqueta", "is_default": True},
            {"label": "1 unidad (23 g)", "amount": 23, "unit": "g", "kcal": 92, "protein_g": 1.4, "carbs_g": 13.8, "fat_g": 3.2, "quality": "etiqueta", "by_unit": True}]})
        row = self.conn.execute("SELECT default_unit FROM foods WHERE id=?", (f["id"],)).fetchone()[0]
        pid = self.conn.execute("SELECT id FROM portions WHERE food_id=? AND amount=23", (f["id"],)).fetchone()[0]
        self.assertEqual(row, "p:%d" % pid)
        core.update_food(self.conn, f["id"], {"default_unit": None, "portions": [{"id": pid, "label": "1 barrita (23 g)", "amount": 23, "unit": "g", "kcal": 92,
            "protein_g": 1.4, "carbs_g": 13.8, "fat_g": 3.2, "quality": "etiqueta", "by_unit": True}]})
        self.assertEqual(self.conn.execute("SELECT default_unit FROM foods WHERE id=?", (f["id"],)).fetchone()[0], "p:%d" % pid)


class TestClose(Base):
    def test_close_requires_confirmation_then_protects(self):
        self.add("avena", 60, "g")
        core.update_day(self.conn, D1, {"neat_kcal": 150})
        r = core.close_day(self.conn, D1)
        self.assertFalse(r["closed"]); self.assertTrue(r["has_important"])
        codes = {w["code"] for w in r["warnings"]}
        self.assertTrue({"pasos"} <= codes and not ({"peso", "actividad"} & codes))
        core.update_day(self.conn, D1, {"neat_kcal": 150})
        r = core.close_day(self.conn, D1, force=True)
        self.assertTrue(r["closed"])
        with self.assertRaises(ClosedDayError):
            self.add("avena", 10, "g")
        with self.assertRaises(ClosedDayError):
            core.update_day(self.conn, D1, {"weight_kg": 81})
        with self.assertRaises(ApiError) as ctx:
            dispatch(self.conn, "PUT", "/api/days/%s" % D1, {}, {"steps": 1})
        self.assertEqual(ctx.exception.status, 409)
        core.reopen_day(self.conn, D1, "corregir peso")
        core.update_day(self.conn, D1, {"weight_kg": 81.2, "steps": 9000, "rest_day": True})
        core.update_day(self.conn, D1, {"neat_kcal": 150})
        r = core.close_day(self.conn, D1)
        self.assertTrue(r["closed"]); self.assertEqual(r["version"], 2)
        snap = core.day_state(self.conn, D1)["closure"]["summary"]
        self.assertEqual(snap["weight_kg"], 81.2)
        old = self.conn.execute("SELECT * FROM closures WHERE date=? AND version=1", (D1,)).fetchone()
        self.assertEqual(old["reopen_reason"], "corregir peso")

    def test_complete_day_closes_directly(self):
        self.add("avena", 60, "g", meal="desayuno"); self.add("avena", 60, "g", meal="almuerzo"); self.add("avena", 60, "g", meal="cena")
        core.update_day(self.conn, D1, {"weight_kg": 81.5, "steps": 8000})
        core.add_activity(self.conn, {"date": D1, "type": "fuerza", "minutes": 70, "intensity": "normal"})
        core.update_day(self.conn, D1, {"neat_kcal": 150})
        self.assertTrue(core.close_day(self.conn, D1)["closed"])


class TestEnergy(Base):
    def test_no_double_counting(self):
        core.update_day(self.conn, D1, {"weight_kg": 80, "steps": 10000})
        core.add_activity(self.conn, {"date": D1, "type": "carrera", "minutes": 30, "intensity": "normal",
                                      "steps_in_activity": 4500})
        en = core.energy(self.conn, D1, 2500)
        s = core.settings(self.conn)
        h = float(s["altura_cm"]); age = float(s["edad"])
        self.assertEqual(en["bmr"], round(10 * 80 + 6.25 * h - 5 * age + 5))
        self.assertEqual(en["steps_effective"], 5500)
        stride = h * 0.415 / 100
        self.assertEqual(en["steps_kcal"], round(5500 * stride / 1000 * 80 * 0.5))
        self.assertEqual(en["exercise_kcal"], round((9.8 - 1) * 80 * 0.5))  # neto: MET − 1
        self.assertEqual(en["tef"], 250)
        self.assertEqual(en["total"], round(en["bmr"] + en["tef"] + en["neat"] + en["steps_kcal"] + en["exercise_kcal"]), )

    def test_manual_net_kcal_and_missing_steps(self):
        core.add_activity(self.conn, {"date": D1, "type": "hyrox", "minutes": 60, "kcal_net": 500})
        en = core.energy(self.conn, D1, 0)
        self.assertEqual(en["exercise_kcal"], 500); self.assertFalse(en["complete"]); self.assertIsNone(en["steps_kcal"])
        self.assertFalse(en["weight_measured"])

    def test_moving_average(self):
        for i, w in enumerate([82.0, 81.0, 81.5]):
            core.update_day(self.conn, "2026-11-%02d" % (9 + i), {"weight_kg": w})
        a, n = core.avg7(self.conn, "2026-11-11")
        self.assertAlmostEqual(a, 81.5); self.assertEqual(n, 3)


class TestPersistence(Base):
    def test_rev_and_events(self):
        r0 = core.rev(self.conn) if hasattr(core, "rev") else None
        from salud.db import rev
        r0 = rev(self.conn)
        self.add("avena", 50, "g")
        self.assertEqual(rev(self.conn), r0 + 1)
        ev = core.events(self.conn, D1)
        self.assertEqual(ev[0]["action"], "add_entry")

    def test_backup_and_export(self):
        self.add("avena", 50, "g")
        p = core.backup(self.conn, "test", dest_dir=self.tmp.name)
        self.assertTrue(os.path.exists(p))
        z = zipfile.ZipFile(io.BytesIO(core.export_zip_bytes(self.conn)))
        data = json.loads(z.read("salud_completo.json"))
        self.assertEqual(len(data["foods"]), 34); self.assertEqual(len(data["entries"]), 1)
        self.assertIn("csv/entries.csv", z.namelist())

    def test_reconnect_persists(self):
        self.add("avena", 50, "g")
        path = self.conn.execute("PRAGMA database_list").fetchone()[2]
        self.conn.close()
        self.conn = connect(path)
        self.assertEqual(core.day_state(self.conn, D1)["entry_count"], 1)


class TestTraining(Base):
    W = {"date": D1, "title": "Pecho", "duration_min": 60, "activity_type": "fuerza", "exercises": [
        {"name": "Press Banca (Barra)", "kind": "peso", "sets": [{"type": "W", "weight_kg": 40, "reps": 10},
                                                              {"weight_kg": 70, "reps": 12}, {"weight_kg": 70, "reps": 10}]},
        {"name": "Fondos", "kind": "lastre", "sets": [{"weight_kg": 60, "reps": 13}]}]}

    def test_age_from_birthday(self):
        core.update_settings(self.conn, {"fecha_nacimiento": "2003-05-20"})
        s = core.settings(self.conn)
        self.assertEqual(core.age_on(s, "2026-05-19"), 22)
        self.assertEqual(core.age_on(s, "2026-05-20"), 23)

    def test_hevy_1rm_and_settings(self):
        from salud import training as T
        self.assertAlmostEqual(T.e1rm(75, 10), 100)
        self.assertAlmostEqual(T.e1rm(20, 35), 40)
        self.assertAlmostEqual(T.e1rm(185, 16), 185 / 0.65)
        r = T.set_exercise_settings(self.conn, {"name": "Press de Piernas", "machine_kg": 45, "equipment": "discos"})
        self.assertEqual(r["machine_kg"], 45)
        self.assertEqual(T.exercise_settings(self.conn)["press de piernas"]["equipment"], "discos")
        self.assertEqual(T._norm_ex("Dead Hang"), T._norm_ex("Colgado en barra"))

    def test_workout_creates_activity_and_volume(self):
        from salud import training as T
        w = T.create_workout(self.conn, self.W)
        self.assertEqual(w["sets_count"], 4)  # como Hevy: cuenta el calentamiento
        self.assertEqual(w["work_sets_count"], 3)
        self.assertEqual(w["volume_kg"], round(40 * 10 + 70 * 22 + (81.5 + 60) * 13))  # como Hevy: incluye el calentamiento y, en fondos con lastre, el peso corporal
        acts = core.day_activities(self.conn, D1)
        self.assertEqual(len(acts), 1); self.assertEqual(acts[0]["minutes"], 60)
        self.assertGreater(core.energy(self.conn, D1, 0)["exercise_kcal"], 0)
        T.update_workout(self.conn, w["id"], {"duration_min": 90})
        self.assertEqual(core.day_activities(self.conn, D1)[0]["minutes"], 90)
        T.delete_workout(self.conn, w["id"])
        self.assertEqual(core.day_activities(self.conn, D1), [])

    def test_records_una_vez_por_entreno(self):
        from salud import training as T
        remo = lambda m, s: {"name": "Máquina de Remo", "kind": "cardio", "sets": [{"distance_m": m, "seconds": s}]}
        T.create_workout(self.conn, {"date": "2026-11-02", "title": "A", "activity_type": "hyrox", "exercises": [remo(500, 120)]})
        w = T.create_workout(self.conn, {"date": D1, "title": "B", "activity_type": "hyrox", "exercises": [remo(700, 240), remo(1000, 343), remo(400, 120)]})
        got = [ex["prs"] for ex in w["exercises"]]
        self.assertEqual(got[0], []); self.assertIn("dist", got[1]); self.assertIn("secs", got[1]); self.assertEqual(got[2], [])

    def test_previous_and_history(self):
        from salud import training as T
        T.create_workout(self.conn, dict(self.W, date="2026-11-02"))
        w = T.create_workout(self.conn, self.W)
        self.assertEqual(w["exercises"][0]["previous"]["date"], "2026-11-02")
        self.assertEqual(len(T.exercise_history(self.conn, "press banca (barra)")), 2)

    def test_merge_exercises(self):
        from salud import training as T
        import copy
        old = copy.deepcopy(self.W); old["date"] = "2026-11-02"
        old["exercises"][0]["name"] = "Press Banca Viejo"
        T.create_workout(self.conn, old)
        T.create_workout(self.conn, self.W)
        self.assertEqual(len(T.exercise_history(self.conn, "press banca (barra)")), 1)
        T.set_exercise_settings(self.conn, {"name": "Press Banca Viejo", "same_as": "Press Banca (Barra)"})
        self.assertEqual(len(T.exercise_history(self.conn, "press banca (barra)")), 2)
        self.assertEqual(len(T.exercise_history(self.conn, "Press Banca Viejo")), 2)
        n = [e for e in T.exercise_names(self.conn) if e["sessions"] == 2]
        self.assertEqual(n[0]["name"], self.W["exercises"][0]["name"])
        self.assertIn("Press Banca Viejo", n[0]["also"])
        with self.assertRaises(core.ValidationError):  # no se puede unir al revés a la vez
            T.set_exercise_settings(self.conn, {"name": "Press Banca (Barra)", "same_as": "Press Banca Viejo"})
        T.set_exercise_settings(self.conn, {"name": "Press Banca Viejo", "same_as": ""})
        self.assertEqual(len(T.exercise_history(self.conn, "press banca (barra)")), 1)

    def test_steps_total(self):
        r = core.ingest_health(self.conn, {"steps": "8123", "date": D1})
        self.assertEqual(r["dias"][0]["pasos"], 8123)
        self.assertEqual(core.get_day_row(self.conn, D1)["steps"], 8123)
        core.ingest_health(self.conn, {"steps": [{"count": 100, "start_time": D1 + "T10:00:00+01:00", "end_time": D1 + "T10:15:00+01:00"}]})
        core.ingest_health(self.conn, {"steps": 9000, "date": D1})  # el total sustituye a los tramos
        self.assertEqual(core.get_day_row(self.conn, D1)["steps"], 9000)

    def test_steps_daily_then_buckets(self):
        core.ingest_health(self.conn, {"steps": [{"count": 500, "start_time": D1 + "T00:00:00+01:00", "end_time": D1 + "T19:48:00+01:00"}]})
        self.assertEqual(core.get_day_row(self.conn, D1)["steps"], 500)
        core.ingest_health(self.conn, {"steps": [{"count": 300, "start_time": D1 + "T19:00:00+01:00", "end_time": D1 + "T19:15:00+01:00"}]})
        self.assertEqual(core.get_day_row(self.conn, D1)["steps"], 300)  # el total del día se sustituye por los tramos

    def test_body_from_phone(self):
        from salud import training as T
        p = {"weight": [{"kilograms": 81.6, "time": D1 + "T08:01:10+01:00"}], "body_fat": [{"percentage": 18.2, "time": D1 + "T08:01:10+01:00"}],
             "basal_metabolic_rate": [{"watts": 85.0, "time": D1 + "T08:01:10+01:00"}]}
        r = core.ingest_health(self.conn, p)
        self.assertTrue(r["bascula"][0]["nuevo"])
        self.assertEqual(core.get_day_row(self.conn, D1)["weight_kg"], 81.6)
        b = self.conn.execute("SELECT * FROM body_metrics WHERE date=?", (D1,)).fetchall()
        self.assertEqual(len(b), 1); self.assertEqual(b[0]["fat_pct"], 18.2); self.assertAlmostEqual(b[0]["bmr_kcal"], 1755.26, 1)
        core.ingest_health(self.conn, p)  # reenviado: no duplica
        self.assertEqual(self.conn.execute("SELECT COUNT(*) FROM body_metrics WHERE date=?", (D1,)).fetchone()[0], 1)
        # otro pesaje con el mismo peso minutos después: se guarda aparte, sin cambiar el peso del día
        core.ingest_health(self.conn, {"weight": [{"kilograms": 81.6, "time": D1 + "T08:05:00+01:00"}], "body_fat": [{"percentage": 17.9, "time": D1 + "T08:05:00+01:00"}]})
        self.assertEqual(self.conn.execute("SELECT COUNT(*) FROM body_metrics WHERE date=?", (D1,)).fetchone()[0], 2)
        self.assertEqual(core.get_day_row(self.conn, D1)["weight_time"], "08:01")

    def test_note_variant(self):
        from salud import training as T
        self.assertEqual(T.note_variant("Dominada", "A un brazo sin goma"), "Dominada a una mano")
        self.assertEqual(T.note_variant("Dominada", "a una mano con goma morada"), "Dominada a una mano (asistida)")
        self.assertEqual(T.note_variant("Dominada", "A un brazo"), "Dominada a una mano (asistida)")
        self.assertEqual(T.note_variant("Dominada", "agarre ancho"), "Dominada")
        self.assertEqual(T.note_variant("Press Banca (Barra)", "a una mano"), "Press Banca (Barra)")

    def test_closed_day_blocks_workout(self):
        from salud import training as T
        core.update_day(self.conn, D1, {"neat_kcal": 150})
        core.close_day(self.conn, D1, force=True)
        with self.assertRaises(ClosedDayError):
            T.create_workout(self.conn, self.W)

    def test_body_metrics(self):
        from salud import training as T
        r = T.add_body(self.conn, {"date": D1, "weight_kg": 81.4, "fat_pct": 18.5, "time": "08:00"})
        self.assertTrue(r["day_weight_updated"])
        self.assertEqual(core.get_day_row(self.conn, D1)["weight_kg"], 81.4)
        r = T.add_body(self.conn, {"date": D1, "weight_kg": 81.0})
        self.assertFalse(r["day_weight_updated"])  # no pisa el peso del día salvo que se pida

    def test_food_image(self):
        from salud import training as T
        T.PHOTO_DIR = os.path.join(self.tmp.name, "fotos")
        png = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=="
        r = T.set_food_image(self.conn, self.food("avena")["id"], data_url=png)
        self.assertTrue(os.path.exists(os.path.join(self.tmp.name, r["image"])))
        self.assertEqual(self.food("avena")["image"], r["image"])


class TestHevy(Base):
    def test_sync_maps_workouts(self):
        from salud import hevy as H
        core.set_setting(self.conn, "hevy_api_key", "00000000-0000-0000-0000-000000000000")
        wk = {"id": "abc", "title": "Pecho", "description": "ok", "start_time": "2026-11-09T17:30:00Z", "end_time": "2026-11-09T18:42:00Z",
              "exercises": [{"index": 0, "title": "Bench Press (Barbell)", "exercise_template_id": "T1", "sets": [
                  {"index": 0, "type": "warmup", "weight_kg": 40, "reps": 10}, {"index": 1, "type": "normal", "weight_kg": 70, "reps": 12}]},
                  {"index": 1, "title": "Dips", "exercise_template_id": "T2", "sets": [{"index": 0, "type": "failure", "weight_kg": 20, "reps": 12}]},
                  {"index": 2, "title": "Old", "exercise_template_id": "T3", "sets": []}]}
        old = {"id": "old1", "title": "Espalda", "start_time": "2026-04-01T17:00:00Z", "end_time": "2026-04-01T18:00:00Z", "exercises": []}
        tpls = {"T1": {"type": "weight_reps"}, "T2": {"type": "bodyweight_reps"}, "T3": {"type": "reps_only"}}
        calls = []
        def fake(key, path, params=None):
            calls.append(path)
            if path.startswith("/v1/exercise_templates/"):
                t = path.rsplit("/", 1)[1]
                return {"id": t, "title": t, **tpls[t]}
            return {"page": 1, "page_count": 1, "events": [{"type": "updated", "workout": wk}, {"type": "updated", "workout": old}]}
        H._get = fake
        r = H.sync(self.conn)
        self.assertEqual(r["created"], 2)
        from salud import training as T
        ws = T.list_workouts(self.conn)
        new = [w for w in ws if w["hevy_id"] == "abc"][0]
        self.assertEqual(new["duration_min"], 72)
        self.assertEqual(new["exercises"][1]["kind"], "lastre")
        self.assertEqual(new["exercises"][0]["sets"][0]["type"], "calentamiento")
        self.assertEqual(len(core.day_activities(self.conn, new["date"])), 1)
        self.assertEqual(core.day_activities(self.conn, "2026-04-01"), [])  # histórico: sin gasto ni día
        r = H.sync(self.conn)  # idempotente
        self.assertEqual(r["created"], 0); self.assertEqual(r["updated"], 2)
        self.assertEqual(len(T.list_workouts(self.conn)), 2)


class TestProfileDefaults(unittest.TestCase):
    def test_new_account_has_no_invented_profile(self):
        with tempfile.TemporaryDirectory() as t:
            conn = connect(os.path.join(t, "n.db")); core.ensure_defaults(conn)
            en = core.energy(conn, D1, 0)
            self.assertIsNone(en["bmr"]); self.assertIsNone(en["total"]); self.assertIn("peso", en["missing_profile"])
            conn.close()


class TestAgentTokens(unittest.TestCase):
    def test_tokens_per_agent_legacy_and_revoke(self):
        import json as _j
        from salud import auth
        with tempfile.TemporaryDirectory() as base:
            auth.set_password(base, "ana", "contrasena123", "Ana")
            legacy = auth.new_api_token(base, "ana")
            # simula el formato antiguo (un solo token)
            us = auth.list_users(base); t = us["ana"].pop("tokens")[0]; us["ana"]["api_token"] = t["hash"]
            auth._write(auth.users_path(base), us)
            self.assertEqual(auth.token_user(base, legacy, "Claude"), "ana")
            t2 = auth.new_api_token(base, "ana", "codex")
            self.assertEqual(auth.token_user(base, t2, "chatgpt"), "ana")
            ts = auth.list_tokens(base, "ana")
            self.assertEqual(sorted(x["agent"] for x in ts), ["chatgpt", "claude"])
            self.assertEqual([x["kind"] for x in ts if x["agent"] == "chatgpt"], ["codex"])
            auth.revoke_api_token(base, "ana", [x["id"] for x in ts if x["agent"] == "claude"][0])
            self.assertIsNone(auth.token_user(base, legacy))
            self.assertEqual(auth.token_user(base, t2), "ana")
            auth.revoke_api_token(base, "ana")
            self.assertIsNone(auth.token_user(base, t2))


class TestStrengthLevel(Base):
    PAGE = ("<h2 class='t'>Male Pull Ups Standards</h2>" + ("<table class=\"table is-striped is-fullwidth is-narrow has-text-right\"><tr><th>BW</th></tr>"
            "<tr><td>50</td><td>&lt; 1</td><td>6</td><td>14</td><td>24</td><td>34</td></tr></table>") * 2 +
            ("<table class=\"table is-striped is-fullwidth is-narrow has-text-right\"><tr><th>BW</th></tr>"
             "<tr><td>50</td><td>-5 kg</td><td>+7 kg</td><td>+22 kg</td><td>+39 kg</td><td>+56 kg</td></tr></table>") * 2)

    def test_parse_cache_and_setting(self):
        from salud import strengthlevel as SL
        page = self.PAGE + self.PAGE.replace("Male", "Female")
        with tempfile.TemporaryDirectory() as d:
            calls = []
            data = SL.get(d, "pull-ups", fetch=lambda u: calls.append(u) or page)
            self.assertEqual(data["name"], "Pull Ups")
            self.assertEqual(data["H"]["reps"][0], [50, 0.5, 6, 14, 24, 34])
            self.assertEqual(data["M"]["add"][0], [50, -5, 7, 22, 39, 56])
            SL.get(d, "pull-ups", fetch=lambda u: calls.append(u) or page)
            self.assertEqual(len(calls), 1)  # la segunda vez sale de la caché
            with self.assertRaises(SL.SLError):
                SL.get(d, "../etc", fetch=lambda u: page)
        r = dispatch(self.conn, "PUT", "/api/exercise-settings", {}, {"name": "Dominadas Escapulares", "sl_slug": "https://strengthlevel.com/strength-standards/scapular-pull-ups/kg"}, "web")
        self.assertEqual(r["sl_slug"], "scapular-pull-ups")


class TestNotes(Base):
    def test_notes_roundtrip(self):
        self.assertEqual(dispatch(self.conn, "GET", "/api/notes/claude", {}, {}, "chat")["body"], "")
        dispatch(self.conn, "PUT", "/api/notes/claude", {}, {"body": "- objetivo 2.450 kcal"}, "chat")
        self.assertEqual(dispatch(self.conn, "GET", "/api/notes/claude", {}, {}, "chat")["body"], "- objetivo 2.450 kcal")
        with self.assertRaises(ApiError):
            dispatch(self.conn, "PUT", "/api/notes/claude", {}, {"body": 5}, "chat")


class TestUploadLink(unittest.TestCase):
    def test_token_firma_caducidad_y_un_uso(self):
        import tempfile
        from salud import auth
        d = tempfile.mkdtemp()
        t = auth.upload_token(d, "ana", "habitual", 7)
        self.assertEqual(auth.upload_check(d, t), ("ana", "habitual", 7))
        self.assertIsNone(auth.upload_check(d, t[:-2] + "00"))  # firma alterada
        self.assertIsNone(auth.upload_check(d, auth.upload_token(d, "ana", "alimento", 1, ttl=-1)))  # caducado
        auth.upload_used(t)
        self.assertIsNone(auth.upload_check(d, t))  # ya usado


class TestHcSessions(unittest.TestCase):
    def test_sesion_detectada_y_aviso_al_cerrar(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        conn = connect(os.path.join(tmp.name, "t.db"))
        init_db(conn)
        d = "2026-11-11"
        core.ingest_health(conn, {"exercise": [
            {"type": "EXERCISE_TYPE_STRENGTH_TRAINING", "start_time": d + "T17:30:00Z", "end_time": d + "T18:45:00Z", "duration_seconds": 4500},
            {"type": "EXERCISE_TYPE_WALKING", "start_time": d + "T09:00:00Z", "end_time": d + "T09:20:00Z", "duration_seconds": 1200}]}, "movil")
        ses = core.hc_sessions(conn, d)
        self.assertEqual(len(ses), 1)  # la caminata no cuenta como entreno
        self.assertEqual((ses[0]["tipo"], ses[0]["registrada"]), ("fuerza", False))
        codes = {w["code"] for w in core.close_check(conn, d)["warnings"]}
        self.assertIn("entreno", codes)
        from salud import training as T
        T.create_workout(conn, {"date": d, "start_time": "18:40", "title": "Pecho", "duration_min": 70,
                                "exercises": [{"name": "Press Banca (Barra)", "kind": "peso", "sets": [{"weight_kg": 60, "reps": 8}]}]})
        self.assertTrue(core.hc_sessions(conn, d)[0]["registrada"])  # el entreno de Hevy cubre la sesión del móvil
        self.assertNotIn("entreno", {w["code"] for w in core.close_check(conn, d)["warnings"]})


class TestHevyAgente(Base):
    def test_solo_marca_con_datos_de_la_api_de_hevy(self):
        from unittest import mock
        from salud import hevy as H
        d = "2026-11-11"
        with mock.patch.object(core, "today", lambda: d):
            core.ingest_health(self.conn, {"exercise": [{"type": "EXERCISE_TYPE_STRENGTH_TRAINING", "start_time": d + "T17:30:00Z",
                                                        "end_time": d + "T18:45:00Z", "duration_seconds": 4500}]}, "movil")
            self.assertEqual(len(core.pending_sessions(self.conn)), 1)
            # JSON sin ids (p. ej. hecho a partir de capturas) o subido desde la web: no cuenta como «Hevy conectado al agente»
            H.import_json(self.conn, {"workouts": [{"title": "A", "start_time": d + "T08:00:00Z", "end_time": d + "T09:00:00Z", "exercises": []}]}, "chat")
            H.import_json(self.conn, {"workouts": [{"id": "w0", "title": "B", "start_time": d + "T10:00:00Z", "end_time": d + "T11:00:00Z",
                                                    "exercises": [{"title": "X", "exercise_template_id": "T", "sets": [{"weight_kg": 10, "reps": 5}]}]}]}, "web")
            self.assertIsNone(core.get_setting(self.conn, "hevy_agente"))
            H.import_json(self.conn, {"workouts": [{"id": "w1", "title": "Pecho", "start_time": d + "T17:35:00Z", "end_time": d + "T18:40:00Z",
                                                    "exercises": [{"title": "Press", "exercise_template_id": "T1", "sets": [{"weight_kg": 60, "reps": 8}]}]}]}, "chat")
            self.assertIsNotNone(core.get_setting(self.conn, "hevy_agente"))
            self.assertEqual(core.pending_sessions(self.conn), [])
            self.assertTrue(H.status(self.conn)["agente"])
            # sin exercise_type (el conector no lo trae): usa el tipo que ya tenía el ejercicio
            from salud import training as T
            T.create_workout(self.conn, {"date": "2026-11-01", "title": "Calis", "exercises": [{"name": "Dominada Asistida", "kind": "asistido", "sets": [{"weight_kg": -20, "reps": 8}]}]})
            H.import_json(self.conn, {"workouts": [{"id": "w2", "title": "Calis", "start_time": d + "T07:00:00Z", "end_time": d + "T07:30:00Z",
                                                    "exercises": [{"title": "Dominada Asistida", "exercise_template_id": "T9", "sets": [{"weight_kg": 15, "reps": 9}]}]}]}, "chat")
            w2 = [w for w in T.list_workouts(self.conn) if w["hevy_id"] == "w2"][0]
            self.assertEqual(w2["exercises"][0]["kind"], "asistido")


class TestKcalAgente(Base):
    def test_kcal_netas_del_agente(self):
        from salud import training as T
        d = core.today()
        w = T.create_workout(self.conn, {"date": d, "start_time": "18:00", "title": "Pierna", "duration_min": 80, "intensity": "dura", "kcal_netas": 410,
                                         "exercises": [{"name": "Sentadilla (Barra)", "kind": "peso", "sets": [{"weight_kg": 100, "reps": 5}]}]})
        self.assertEqual((w["kcal"], w["kcal_source"]), (410, "agente"))
        w = T.update_workout(self.conn, w["id"], {"title": "Pierna pesada"})  # sin kcal: se mantienen
        self.assertEqual(w["kcal"], 410)
        w = T.update_workout(self.conn, w["id"], {"kcal_netas": 380})
        self.assertEqual(w["kcal"], 380)


class TestStepProjection(Base):
    def _day(self, d, per_hour, upto=24):
        """Pasos por horas de un día (dict hora → pasos) hasta la hora `upto`, como los manda el móvil."""
        tot = 0
        for hh in range(upto):
            n = per_hour.get(hh, 0)
            self.conn.execute("INSERT INTO step_buckets(start,end,steps,received_at) VALUES(?,?,?,?)",
                              ("%sT%02d:00:00" % (d, hh), "%sT%02d:00:00" % (d, hh + 1) if hh < 23 else "%sT23:59:59" % d, n, "x"))
            tot += n
        core._ensure_day(self.conn, d)
        self.conn.execute("UPDATE days SET steps=?, steps_auto=1 WHERE date=?", (tot, d))
        return tot

    def test_media_ritmo_y_a_mano(self):
        from unittest import mock
        d = "2026-11-12"  # jueves
        usual = {9: 1000, 13: 2000, 18: 3000}  # 6.000 al día: 1.000 antes de las 10, 5.000 después
        for k in (1, 2):
            self._day(core.shift(d, -7 * k), usual)
        with mock.patch.object(core, "today", lambda: d):
            self._day(d, {8: 300}, upto=10)  # a las 10:00 lleva 300: por detrás → su media
            sp = core.step_projection(self.conn, d)
            self.assertEqual((sp["mode"], sp["steps"]), ("media", 6000))
            self.conn.execute("DELETE FROM step_buckets WHERE substr(start,1,10)=?", (d,))
            self._day(d, {8: 4000}, upto=10)  # lleva 4.000 a las 10:00: 4.000 + 5.000 que suele andar después
            sp = core.step_projection(self.conn, d)
            self.assertEqual((sp["mode"], sp["steps"], sp["rest"], sp["from"], sp["rest_label"]), ("ritmo", 9000, 5000, "10:00", "los jueves"))
            core.update_day(self.conn, d, {"steps": 7500}, "test")  # a mano: ese número y ya
            sp = core.step_projection(self.conn, d)
            self.assertEqual((sp["mode"], sp["steps"]), ("manual", 7500))


class TestCalibration(unittest.TestCase):
    def test_descubre_el_error_del_gasto(self):
        import random
        from unittest import mock
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        conn = connect(os.path.join(tmp.name, "t.db"))
        init_db(conn)
        core.update_settings(conn, {"sexo": "H", "altura_cm": "185", "fecha_nacimiento": "2003-04-30"}, "test")
        rnd = random.Random(3)
        days = [core.shift("2026-10-01", i) for i in range(42)]
        w = 82.0
        with mock.patch.object(core, "today", lambda: days[-1]):
            for d in days:
                steps = rnd.choice([2000, 5000, 9000, 14000])
                core.update_day(conn, d, {"weight_kg": round(w + rnd.gauss(0, 0.3), 1), "steps": steps, "neat_kcal": 150}, "test")
                core.add_estimate(conn, {"date": d, "meal": "almuerzo", "name": "comida", "kcal": 2500, "protein_g": 150, "carbs_g": 300, "fat_g": 70}, "test")
                en = core.energy(conn, d, 2500, raw=True)
                real = en["total"] + 200 + 0.3 * en["steps_kcal_raw"]   # el cuerpo gasta 200 kcal más de base y un 30 % más andando
                core.close_day(conn, d, force=True)
                w += (2500 - real) / 7700
            cal = core.calibration(conn, apply=False)
        self.assertTrue(cal["ready"], cal.get("reason"))
        self.assertLess(abs(cal["estimate"]["cal_ajuste_kcal"] - 200), 120)
        self.assertLess(abs(cal["estimate"]["cal_pasos_factor"] - 1.3), 0.25)


if __name__ == "__main__":
    unittest.main()


class TestDynamicTarget(Base):
    def test_balance_queda_en_la_diferencia(self):
        core.set_target(self.conn, {"valid_from": D1, "mode": "gasto", "kcal_offset": -300, "protein_per_kg": 2, "fat_min_pct": 25, "fat_max_pct": 35}, "test")
        core.update_day(self.conn, D2, {"steps": 8000}, "test")
        st = core.day_state(self.conn, D2)
        tg = st["target"]
        self.assertTrue(tg["dynamic"])
        # si come exactamente el objetivo, el balance (comido − gasto con su TEF) queda en −300
        tef = float(core.settings(self.conn)["tef_pct"])
        gasto = tg["base_kcal"] + tef * tg["kcal"]
        self.assertAlmostEqual(tg["kcal"] - gasto, -300, delta=2)
        self.assertEqual(tg["protein_g"], round(2 * 81.5))

    def test_fijo_que_no_cuadra(self):
        from salud.db import ValidationError
        with self.assertRaises(ValidationError):
            core.set_target(self.conn, {"valid_from": D1, "kcal": 1200, "protein_g": 250, "fat_min_g": 60}, "test")


class TestOffRacion(unittest.TestCase):
    def test_raciones(self):
        from salud.off import _serving
        sv = lambda q, sq, ss, cats=(): _serving({"quantity": q, "serving_quantity": sq, "serving_size": ss, "categories_tags": list(cats)}, "g")
        self.assertEqual(sv("150 g (6 x 25 g)", 25, "25g")["label"], "1 unidad (25 g)")
        self.assertTrue(sv("150 g (6 x 25 g)", 25, "25g")["per_unit"])
        self.assertEqual(sv("138 g", 23, "23 g", ["en:cereal-bars"])["label"], "1 unidad (23 g)")
        self.assertIsNone(sv("375 g", 30, "30 g"))  # una ración de X g sin más no se añade
        self.assertIsNone(sv("1 l", 100, "100 ml"))
        self.assertEqual(sv("300 g", 300, "300 g")["label"], "1 paquete (300 g)")
        self.assertEqual(sv("200 g", 23, "1 barrita (23 g)")["label"], "1 barrita (23 g)")
        self.assertTrue(sv("200 g", 23, "1 barrita (23 g)")["per_unit"])


class TestActividad(Base):
    def test_quien_y_que(self):
        from salud import activity as A
        av = self.food("avena")
        core.add_entry(self.conn, {"date": D1, "food_id": av["id"], "unit_key": "g", "quantity": 50, "meal": "desayuno"}, "agente:chatgpt")
        core.add_entry(self.conn, {"date": D1, "food_id": av["id"], "unit_key": "g", "quantity": 30, "meal": "cena"}, "web")
        r = A.feed(self.conn)
        top = r["items"][:2]
        self.assertEqual(top[0]["who"], "tu"); self.assertIn("30 g de", top[0]["text"]); self.assertIn("la cena", top[0]["text"])
        self.assertEqual(top[1]["who"], "agente:chatgpt"); self.assertIn("desayuno", top[1]["text"])
        self.assertIn("agente:chatgpt", r["who"])
        self.assertTrue(all(i["who"] == "agente:chatgpt" for i in A.feed(self.conn, who="agente:chatgpt")["items"]))


class TestHevyPorAgente(Base):
    def test_cada_agente_avisa(self):
        from salud import hevy as H
        H.mark_agent(self.conn, "agente:claude", True)
        H.mark_agent(self.conn, "agente:chatgpt", False)
        self.assertEqual(set(H.agents_with_hevy(self.conn)), {"claude"})
        H.mark_agent(self.conn, "agente:chatgpt", True)
        H.mark_agent(self.conn, "agente:claude", False)
        self.assertEqual(set(H.agents_with_hevy(self.conn)), {"chatgpt"})
        self.assertTrue(core.get_setting(self.conn, "hevy_agente"))
        H.mark_agent(self.conn, "web", False)
        self.assertEqual(H.agents_with_hevy(self.conn), {})
        self.assertFalse(core.get_setting(self.conn, "hevy_agente"))


class TestIphoneConduit(Base):
    def test_traduce_y_guarda(self):
        from salud import ios as IOS
        from datetime import datetime, timezone
        ms = lambda s: str(int(datetime.fromisoformat(s).replace(tzinfo=timezone.utc).timestamp() * 1000))
        ph = {"name": "Raquel", "bundleId": "com.apple.health.X", "productType": "iPhone18,3"}
        p = {"schemaVersion": "v1", "batchId": "b", "deviceId": "d", "sentAtUnixMs": "1", "batches": [
            {"hkTypeId": "HKQuantityTypeIdentifierStepCount", "samples": [
                {"uuid": "1", "startUnixMs": ms("2026-11-12T09:00:00"), "endUnixMs": ms("2026-11-12T09:10:00"), "source": ph, "quantity": {"value": 800, "unit": "count"}},
                {"uuid": "2", "startUnixMs": ms("2026-11-12T10:00:00"), "endUnixMs": ms("2026-11-12T10:05:00"), "source": ph, "quantity": {"value": 200.4, "unit": "count"}},
                {"uuid": "3", "startUnixMs": ms("2026-11-12T10:00:00"), "endUnixMs": ms("2026-11-12T10:05:00"), "source": {"name": "Otra", "bundleId": "com.otra"}, "quantity": {"value": 999, "unit": "count"}},
                {"uuid": "4", "startUnixMs": ms("2017-12-01T10:00:00"), "endUnixMs": ms("2017-12-01T10:05:00"), "source": ph, "quantity": {"value": 50, "unit": "count"}}]},
            {"hkTypeId": "HKQuantityTypeIdentifierBodyMass", "samples": [{"uuid": "5", "startUnixMs": ms("2026-11-12T07:30:00"), "endUnixMs": ms("2026-11-12T07:30:00"), "source": ph, "quantity": {"value": 57.2, "unit": "kg"}}]},
            {"hkTypeId": "HKQuantityTypeIdentifierBodyFatPercentage", "samples": [{"uuid": "6", "startUnixMs": ms("2026-11-12T07:30:00"), "endUnixMs": ms("2026-11-12T07:30:00"), "source": ph, "quantity": {"value": 0.207, "unit": "%"}}]},
            {"hkTypeId": "HKWorkoutTypeIdentifier", "samples": [{"uuid": "7", "startUnixMs": ms("2026-11-12T18:00:00"), "endUnixMs": ms("2026-11-12T19:30:00"),
                "source": {"name": "Hevy", "bundleId": "com.hevyapp.hevy"}, "workout": {"activityType": "traditionalStrengthTraining", "durationSeconds": 5400, "brandName": "Pierna"}}]}]}
        hc = IOS.to_hc(p, "2026-11-09")
        self.assertEqual(len(hc["steps"]), 3)  # sin lo de 2017
        r = core.ingest_health(self.conn, hc, "movil")
        # 9 h: solo el iPhone (800); 10 h: iPhone 200 y la pulsera 999 cuentan los mismos pasos → la pulsera, no la suma
        self.assertEqual(r["dias"][0]["pasos"], 800 + 999)
        # en cada hora cuenta el que más tenga (Mi Fitness pasa a Apple Salud solo parte de sus pasos): nunca la suma
        core.ingest_health(self.conn, {"steps": [{"start_time": "2026-11-12T11:30:00+01:00", "end_time": "2026-11-12T11:40:00+01:00", "count": 5000, "origin": "ip", "phone": True}]}, "movil")
        self.assertEqual(core.get_day_row(self.conn, "2026-11-12")["steps"], 800 + 5000)
        bm = self.conn.execute("SELECT weight_kg, fat_pct FROM body_metrics WHERE deleted_at IS NULL").fetchone()
        self.assertAlmostEqual(bm["weight_kg"], 57.2); self.assertAlmostEqual(bm["fat_pct"], 20.7)
        se = self.conn.execute("SELECT type, title, duration_s FROM hc_sessions").fetchone()
        self.assertEqual(se["title"], "Pierna"); self.assertEqual(core._hc_type(se["type"]), "fuerza")


class TestMiFitnessEnAppleSalud(Base):
    def test_pulso_por_horas_sueno_sin_fases_y_pasos_del_reloj(self):
        from salud import ios as IOS, watch as W
        from datetime import datetime, timedelta
        ms = lambda s: str(int(datetime.fromisoformat(s + "+01:00").timestamp() * 1000))
        mf = {"name": "Mi Fitness", "bundleId": "com.xiaomi.miwatch.pro", "productType": "iPhone18,3"}
        ph = {"name": "Raquel", "bundleId": "com.apple.health.X", "productType": "iPhone18,3"}
        hr, n = [], 0
        for hh, vals in ((7, (52, 114, 69, 92)), (8, (71, 95)), (15, (65, 142))):  # cada hora: mín. y máx. (a veces de dos envíos)
            for v in vals:
                n += 1
                hr.append({"uuid": "h%d" % n, "startUnixMs": ms("2026-12-03T%02d:00:00" % hh), "endUnixMs": ms("2026-12-03T%02d:00:00" % (hh + 1)), "source": mf, "quantity": {"value": v, "unit": "count/min"}})
        p = {"schemaVersion": "v1", "batchId": "b", "deviceId": "d", "sentAtUnixMs": "1", "batches": [
            {"hkTypeId": "HKQuantityTypeIdentifierHeartRate", "samples": hr},
            {"hkTypeId": "HKCategoryTypeIdentifierSleepAnalysis", "samples": [
                {"uuid": "s1", "startUnixMs": ms("2026-12-02T23:52:00"), "endUnixMs": ms("2026-12-03T07:00:00"), "source": mf, "category": {"valueName": "inBed"}}]},
            {"hkTypeId": "HKQuantityTypeIdentifierStepCount", "samples": [
                {"uuid": "p1", "startUnixMs": ms("2026-12-03T07:00:00"), "endUnixMs": ms("2026-12-03T07:59:00"), "source": mf, "quantity": {"value": 1809, "unit": "count"}},
                {"uuid": "p2", "startUnixMs": ms("2026-12-03T07:09:00"), "endUnixMs": ms("2026-12-03T07:20:00"), "source": ph, "quantity": {"value": 2500, "unit": "count"}},
                {"uuid": "p3", "startUnixMs": ms("2026-12-03T12:00:00"), "endUnixMs": ms("2026-12-03T12:10:00"), "source": ph, "quantity": {"value": 300, "unit": "count"}}]}]}
        core.ingest_health(self.conn, IOS.to_hc(p, "2026-12-01"), "movil")
        # pasos: en cada hora el que más tenga (a las 7 el iPhone, 2500; a las 12 solo hay iPhone)
        self.assertEqual(core.get_day_row(self.conn, "2026-12-03")["steps"], 2500 + 300)
        r = W.day_hr(self.conn, "2026-12-03")
        self.assertEqual(r["serie"], []); self.assertIsNone(r["media"])
        self.assertEqual(r["rangos"][0], ["07:00", "08:00", 52, 114]); self.assertEqual(r["max"], 142); self.assertEqual(r["min"], 52)
        d = W.fc_range(self.conn, 3, "2026-12-03")["dias"][-1]
        self.assertIsNone(d["media"]); self.assertEqual((d["min"], d["max"]), (52, 142))
        n_ = W.sleep_night(self.conn, "2026-12-03")
        self.assertTrue(n_["sin_fases"]); self.assertEqual(n_["dormido_min"], 428); self.assertIsNone(n_["fc"])


class TestAlcoholYCiclo(Base):
    def test_alcohol(self):
        f = core.create_food(self.conn, {"name": "Cerveza", "status": "etiqueta", "alcohol_pct": 5,
                                         "portions": [{"label": "100 ml", "amount": 100, "unit": "ml", "kcal": 42, "protein_g": 0.3, "carbs_g": 3.5, "fat_g": 0, "quality": "etiqueta", "is_default": True},
                                                      {"label": "1 lata", "amount": 330, "unit": "ml", "kcal": 139, "protein_g": 1, "carbs_g": 11.6, "fat_g": 0, "quality": "etiqueta"}]}, "web")
        lata = [u for u in f["units"] if u["label"] == "1 lata"][0]["key"]
        core.add_entry(self.conn, {"date": "2026-11-14", "meal": "cena", "food_id": f["id"], "unit_key": lata, "quantity": 2}, "web")
        core.add_estimate(self.conn, {"date": "2026-11-14", "meal": "otro", "name": "Cubata de whisky", "kcal": 220, "alcohol_g": 19}, "web")
        a = core.day_alcohol(self.conn, "2026-11-14")
        self.assertAlmostEqual(a["g"], round(2 * 330 * 0.05 * 0.789, 1) + 19, places=0)
        self.assertEqual(len(a["items"]), 2)
        self.assertEqual(core.alcohol_by_day(self.conn, "2026-11-01", "2026-11-30"), {"2026-11-14": a["g"]})
        core.update_food(self.conn, f["id"], {"alcohol_pct": None}, "web")  # sin % vol deja de contar
        self.assertEqual(core.day_alcohol(self.conn, "2026-11-14")["g"], 19)

    def test_ciclo_sin_anticonceptivo(self):
        from salud import ciclo as CY
        core.update_settings(self.conn, {"sexo": "M"}, "web")
        self.assertTrue(CY.cfg(self.conn)["activo"])
        for s0 in ("2026-08-04", "2026-09-01", "2026-09-29", "2026-10-27"):
            CY.set_period(self.conn, s0, 5, "web")
        st = CY.stats(self.conn)
        self.assertEqual(st["media"], 28); self.assertEqual(st["regla_media"], 5); self.assertFalse(st["irregular"])
        pr = CY.predict(self.conn, "2026-11-10")
        self.assertEqual(pr["proxima"], "2026-11-24"); self.assertEqual(pr["dia"], 15); self.assertEqual(pr["ovulacion"], "2026-11-10")
        self.assertEqual(pr["fase"], "fertil")
        self.assertIn("2026-11-20", CY.retention_days(self.conn, "2026-11-01", "2026-11-30"))
        self.assertEqual(CY.predict(self.conn, "2026-11-28")["retraso"], 4)
        CY.set_day(self.conn, "2026-11-12", {"symptoms": ["dolor", "x"], "mood": "bien"}, "web")
        self.assertEqual(CY.days(self.conn, "2026-11-12", "2026-11-12")["2026-11-12"]["symptoms"], ["dolor"])

    def test_ciclo_pildora(self):
        from salud import ciclo as CY
        core.update_settings(self.conn, {"sexo": "M"}, "web")
        CY.save_settings(self.conn, {"metodo": "pildora", "pauta": "21+7", "inicio": "2026-11-01", "hora": "22:00"}, "web")
        p = CY.pill(self.conn)
        self.assertEqual((p["supp_cycle"], p["supp_cycle_start"], p["supp_time"]), ("21+7", "2026-11-01", "22:00"))
        s = CY.pill_state(p, "2026-11-23")
        self.assertTrue(s["descanso"]); self.assertEqual(s["dia"], 23); self.assertEqual(s["siguiente"], "2026-11-29")
        self.assertIn("2026-11-21", CY.retention_days(self.conn, "2026-11-01", "2026-11-30"))
        CY.save_settings(self.conn, {"metodo": "ninguno"}, "web")
        self.assertIsNone(CY.pill(self.conn))  # sin píldora: oculta (no avisa ni sale en suplementos)


class TestSuenoReescrito(Base):
    def test_noche_mandada_dos_veces(self):
        from salud import watch as W
        st = [{"stage": 4, "start_time": "2026-12-03T01:58:00+01:00", "end_time": "2026-12-03T05:00:00+01:00"},
              {"stage": 5, "start_time": "2026-12-03T05:00:00+01:00", "end_time": "2026-12-03T09:01:00+01:00"}]
        core.ingest_health(self.conn, {"app_version": "x", "sleep": [{"start_time": "2026-12-03T01:58:00+01:00", "end_time": "2026-12-03T09:01:00+01:00",
                                                                     "stages": st, "origin": "zepp", "metadata": {"id": "a"}}]}, "movil")
        core.ingest_health(self.conn, {"app_version": "x", "sleep": [{"start_time": "2026-12-03T01:59:00+01:00", "end_time": "2026-12-03T09:01:00+01:00",
                                                                     "stages": st, "origin": "zepp", "metadata": {"id": "b"}}]}, "movil")
        n = W.sleep_night(self.conn, "2026-12-03")
        self.assertLess(n["dormido_min"], 8 * 60)
        # HC Webhook manda el borrado de la vieja («deleted»): se quita de verdad
        r = core.ingest_health(self.conn, {"app_version": "x", "deleted": [{"type": "sleep", "id": "a"}]}, "movil")
        self.assertEqual(r["borrados"], 1)
        self.assertEqual(self.conn.execute("SELECT COUNT(*) FROM metric_samples WHERE kind='sueno'").fetchone()[0], 1)


class TestSuplementos(Base):
    def test_cuando_toca(self):
        from salud import supp_catalog as SC
        b12 = core.create_food(self.conn, SC.food_data("b12"), "web")
        pil = core.create_food(self.conn, dict(SC.food_data("pildora"), supp_cycle_start="2026-11-01"), "web")
        cre = core.create_food(self.conn, SC.food_data("creatina"), "web")
        core.update_day(self.conn, "2026-11-14", {"fiesta": True})
        due = lambda d: {x["name"]: x["due"] for x in core.supplements(self.conn, d)}
        self.assertTrue(due("2026-11-14")["Vitamina B12"]); self.assertFalse(due("2026-11-15")["Vitamina B12"])
        self.assertTrue(due("2026-11-21")["Píldora anticonceptiva"])   # día 21 del ciclo
        self.assertFalse(due("2026-11-22")["Píldora anticonceptiva"])  # descanso
        self.assertTrue(due("2026-11-16")["Creatina monohidrato"])
        w = [x["text"] for x in core.close_check(self.conn, "2026-11-16")["warnings"] if x["code"] == "suplementos"]
        self.assertTrue(any("creatina" in t for t in w)); self.assertFalse(any("b12" in t for t in w))
        self.assertEqual(len(SC.listing()), len(SC.CATALOG))

    def test_estimacion_con_cantidad(self):
        e = core.add_estimate(self.conn, {"date": "2026-11-14", "meal": "otro", "name": "Cubata de whisky", "unit_label": "2 cubalitros", "kcal": 760}, "web")
        self.assertEqual(e["unit_label"], "2 cubalitros")
        e = core.update_entry(self.conn, e["id"], {"unit_label": ""}, "web")
        self.assertEqual(e["unit_label"], "ración estimada")

    def test_constancia(self):
        from salud import supp_catalog as SC
        cre = core.create_food(self.conn, SC.food_data("creatina"), "web")
        self.conn.execute("UPDATE foods SET created_at='2026-11-09 10:00:00' WHERE id=?", (cre["id"],))
        pid = self.conn.execute("SELECT id FROM portions WHERE food_id=?", (cre["id"],)).fetchone()[0]
        for d in ("2026-11-09", "2026-11-10", "2026-11-12", "2026-11-13"):
            core.add_entry(self.conn, {"date": d, "food_id": cre["id"], "unit_key": "p:%d" % pid, "quantity": 1, "meal": "otro", "time": "14:00"}, "web")
        st = [x for x in core.supplements_stats(self.conn, 56, ref="2026-11-14") if x["id"] == cre["id"]][0]
        by = {c["date"]: c["s"] for c in st["days"]}
        self.assertEqual(by["2026-11-11"], "miss"); self.assertEqual(by["2026-11-14"], "hoy"); self.assertEqual(by["2026-11-09"], "ok")
        self.assertEqual((st["ok30"], st["due30"], st["pct30"], st["streak"], st["best"]), (4, 5, 80, 2, 2))
        self.assertEqual(st["usual_time"], "14:00")


class TestReemplazarAlimento(Base):
    def test_reemplaza_y_elimina(self):
        a = core.create_food(self.conn, {"name": "Lomo A", "portions": [{"label": "100 g", "amount": 100, "unit": "g", "kcal": 150, "protein_g": 20, "carbs_g": 1, "fat_g": 7, "is_default": 1, "quality": "etiqueta"},
                                                                       {"label": "1 loncha (10 g)", "amount": 10, "unit": "g", "kcal": 15, "protein_g": 2, "carbs_g": 0.1, "fat_g": 0.7, "quality": "etiqueta"}]}, "test")
        b = core.create_food(self.conn, {"name": "Lomo B", "portions": [{"label": "100 g", "amount": 100, "unit": "g", "kcal": 200, "protein_g": 22, "carbs_g": 1, "fat_g": 12, "is_default": 1, "quality": "etiqueta"}]}, "test")
        pid = next(p for p in N.get_portions(self.conn, a["id"]) if p["amount"] == 10)["id"]
        core.add_entry(self.conn, {"date": D1, "meal": "cena", "food_id": a["id"], "unit_key": "p:%d" % pid, "quantity": 3}, "test")
        u = core.food_usage(self.conn, a["id"])
        self.assertEqual(u["entries"], 1)
        r = core.replace_food(self.conn, a["id"], b["id"], "test")
        self.assertEqual((r["moved"], r["skipped"], r["deleted"]), (1, 0, True))
        e = self.conn.execute("SELECT * FROM entries WHERE food_id=?", (b["id"],)).fetchone()
        self.assertEqual((e["unit_key"], e["quantity"], e["kcal"]), ("g", 30, 60))


class TestRecetaUnificada(unittest.TestCase):
    """Recetas = comidas habituales con raciones: al añadir se apuntan sus alimentos por separado, escalados."""
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(); self.conn = connect(os.path.join(self.tmp.name, "t.db")); init_db(self.conn)
        mk = lambda n, k: core.create_food(self.conn, {"name": n, "status": "etiqueta", "portions": [{"label": "100 g", "amount": 100, "unit": "g", "kcal": k, "protein_g": 1, "carbs_g": 1, "fat_g": 1, "is_default": True}]})
        self.a, self.b = mk("Harina", 350), mk("Leche", 50)

    def test_raciones(self):
        t = core.create_recipe(self.conn, {"name": "Crepes", "recipe_servings": 4, "items": [
            {"food_id": self.a["id"], "unit_key": "g", "quantity": 200}, {"food_id": self.b["id"], "unit_key": "g", "quantity": 400}]})
        self.assertEqual(t["servings"], 4)
        r = core.apply_template(self.conn, t["id"], {"date": "2026-01-02", "meal": "cena", "servings": 1})
        es = core.day_entries(self.conn, "2026-01-02")
        self.assertEqual(len(r["entry_ids"]), 2)
        self.assertEqual(sorted(e["quantity"] for e in es), [50, 100])
        self.assertEqual(round(sum(e["kcal"] for e in es)), 175 + 50)

    def test_calidad_normalizada(self):
        f = core.create_food(self.conn, {"name": "X", "status": "historico", "portions": [{"label": "100 g", "amount": 100, "unit": "g", "kcal": 1, "quality": "provisional"}]})
        self.assertEqual(f["status"], "estimacion")
        g = core.create_food(self.conn, {"name": "Y", "source": "Open Food Facts · 12345678", "portions": [{"label": "100 g", "amount": 100, "unit": "g", "kcal": 1}]})
        self.assertEqual(g["status"], "etiqueta")


class TestOffPaquete(unittest.TestCase):
    def test_paquete_entero_no_por_defecto(self):
        from salud.off import _serving as sv
        P = lambda q, ss, sq: {"quantity": q, "serving_size": ss, "serving_quantity": sq}
        a = sv(P("500 g", "Package (500 g)", 500), "g")
        self.assertEqual((a["label"], a["per_unit"]), ("1 paquete (500 g)", False))
        b = sv(P("330 ml", "330 ml", 330), "ml")
        self.assertEqual((b["label"], b["per_unit"]), ("1 envase (330 ml)", True))


class TestOffBebida(unittest.TestCase):
    def test_bebida_en_ml_aunque_diga_100g(self):
        import json as _j
        from unittest import mock
        from salud import off
        prod = {"status": 1, "product": {"product_name": "Seven UP", "nutrition_data_per": "100g", "serving_size": "100.0g", "serving_quantity": 100,
                "categories_tags": ["en:beverages", "en:sodas"], "nutriments": {"energy-kcal_100g": 19, "proteins_100g": 0, "carbohydrates_100g": 4.7, "fat_100g": 0}}}
        class R:
            def __enter__(self): return self
            def __exit__(self, *a): return False
            def read(self): return _j.dumps(prod).encode()
        with mock.patch("urllib.request.urlopen", return_value=R()):
            self.assertEqual(off.lookup("8410494303365")["unit"], "ml")


class TestPasosEnEntreno(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(); self.conn = connect(os.path.join(self.tmp.name, "t.db")); init_db(self.conn)
        core.update_settings(self.conn, {"sexo": "M", "altura_cm": "165", "edad": "23", "peso_estimado_kg": "60"}, "test")

    def test_sin_tramos_se_restan_por_distancia(self):
        from salud import training as T
        d = core.today()
        core.update_day(self.conn, d, {"steps": 8000})
        T.create_workout(self.conn, {"date": d, "start_time": "20:00", "title": "Hyrox", "duration_min": 60, "activity_type": "hyrox",
                                     "exercises": [{"name": "Correr", "kind": "cardio", "sets": [{"distance_m": 2000, "seconds": 600}]},
                                                   {"name": "Remo", "kind": "cardio", "sets": [{"distance_m": 1000, "seconds": 240}]}]}, "test")
        en = core.energy(self.conn, d)
        self.assertGreater(en["steps_in_activities"], 1500)
        self.assertLess(en["steps_in_activities"], 2500)
        self.assertEqual(en["steps_effective"], 8000 - en["steps_in_activities"])

    def test_generico_distancia_a_pie_y_no_maquinas(self):
        from salud import training as T
        d = core.today()
        core.update_day(self.conn, d, {"steps": 9000})
        T.create_workout(self.conn, {"date": d, "start_time": "19:00", "title": "Mixto", "duration_min": 60, "activity_type": "hyrox",
                                     "exercises": [{"name": "Cinta", "kind": "cardio", "sets": [{"distance_m": 1000, "seconds": 400}]},
                                                   {"name": "Paseo del Granjero", "kind": "cardio", "sets": [{"distance_m": 100}]},
                                                   {"name": "Máquina de Esquí", "kind": "cardio", "sets": [{"distance_m": 1000, "seconds": 240}]},
                                                   {"name": "Bicicleta", "kind": "cardio", "sets": [{"distance_m": 5000, "seconds": 600}]}]}, "test")
        x = core.energy(self.conn, d)["steps_workouts"][0]
        self.assertAlmostEqual(x["run_km"], 1.0)   # cinta a 9 km/h: corriendo aunque el nombre no lo diga
        self.assertAlmostEqual(x["walk_km"], 0.1)  # granjero: andando; esquí y bici no cuentan

    def test_sin_movil_en_el_entreno_no_resta(self):
        from salud import training as T
        d = core.today()
        core.update_day(self.conn, d, {"steps": 5000})
        self.conn.execute("INSERT INTO step_buckets(start,end,steps) VALUES(?,?,?)", (d + "T10:00:00", d + "T10:59:59", 5000))
        self.conn.commit()
        T.create_workout(self.conn, {"date": d, "start_time": "20:00", "title": "Correr", "duration_min": 40, "activity_type": "carrera",
                                     "exercises": [{"name": "Correr", "kind": "cardio", "sets": [{"distance_m": 5000, "seconds": 1500}]}]}, "test")
        self.assertEqual(core.energy(self.conn, d)["steps_in_activities"], 0)


class TestMetricasYSesiones(Base):
    def test_guarda_metricas_del_reloj(self):
        o = {"data_origin": "com.huami.watch.hmwatchmanager"}
        p = {"steps": [], "heart_rate": [{"time": "2026-11-28T17:49:00+01:00", "avg": 71, "min": 70, "max": 74, "bpm": 71, "metadata": dict(o, id="a")},
                                        {"time": "2026-11-28T17:51:00+01:00", "avg": 90, "min": 90, "max": 90, "bpm": 90, "metadata": dict(o, id="b")}],
             "active_calories": [{"calories": 81.0, "start_time": "2026-11-28T00:00:00+01:00", "end_time": "2026-11-29T00:00:00+01:00"}],
             "sleep": [{"start_time": "2026-11-28T00:30:00+01:00", "end_time": "2026-11-28T08:00:00+01:00", "stages": [{"stage": "deep"}]}],
             "algo_nuevo": [{"time": "2026-11-28T10:00:00+01:00", "valor": 3}]}
        r = core.ingest_health(self.conn, p, "movil")
        self.assertEqual(r["metricas"], {"fc": 2, "kcal_activas": 1, "sueno": 1, "algo_nuevo": 1})
        # vuelve a llegar el total del día, ya más alto: se sustituye
        p["active_calories"][0]["calories"] = 120.0
        core.ingest_health(self.conn, p, "movil")
        v = self.conn.execute("SELECT value FROM metric_samples WHERE kind='kcal_activas'").fetchall()
        self.assertEqual([x[0] for x in v], [120.0])
        sl = self.conn.execute("SELECT value, data FROM metric_samples WHERE kind='sueno'").fetchone()
        self.assertEqual(sl["value"], 7.5 * 3600); self.assertIn("deep", sl["data"])
        self.assertEqual(self.conn.execute("SELECT COUNT(*) FROM metric_samples WHERE kind='fc'").fetchone()[0], 2)

    def test_aviso_por_entreno_no_por_dia(self):
        d = "2026-11-17"
        core._ensure_day(self.conn, d)
        for a, b, org in (("09:30", "10:40", "com.hevy"), ("09:31", "10:39", "com.huami"), ("19:00", "20:00", "com.huami")):
            self.conn.execute("INSERT INTO hc_sessions(start, end, type, duration_s, origin) VALUES(?,?,?,?,?)",
                              (d + "T" + a + ":00", d + "T" + b + ":00", "70", 3600, org))
        self.conn.execute("INSERT INTO workouts(date, start_time, duration_min, title) VALUES(?,?,?,?)", (d, "09:30", 70, "Pierna"))
        s = core.hc_sessions(self.conn, d)
        self.assertEqual([x["registrada"] for x in s], [True, True, False])  # el de la tarde falta aunque haya otro subido

    def test_rutas(self):
        from salud import api
        with self.assertRaises(api.ApiError) as e:
            api.dispatch(self.conn, "PUT", "/api/recipes/abc", {}, {})
        self.assertIn("GET|PUT|DELETE /api/templates/<id>", e.exception.message)
        f = core.create_food(self.conn, {"name": "Arroz", "portions": [{"label": "100 g", "amount": 100, "unit": "g", "kcal": 350, "is_default": 1}]})
        t = api.dispatch(self.conn, "POST", "/api/templates", {}, {"name": "Táper", "items": [{"food_id": f["id"], "unit_key": "g", "quantity": 80},
                                                                                              {"food_id": f["id"], "unit_key": "g", "quantity": 20}]})
        g = api.dispatch(self.conn, "GET", "/api/recipes/%d" % t["id"], {}, {})
        self.assertEqual(g["name"], "Táper")
        api.dispatch(self.conn, "PUT", "/api/recipes/%d" % t["id"], {}, {"name": "Táper de arroz"})
        self.assertEqual(api.dispatch(self.conn, "GET", "/api/templates/%d" % t["id"], {}, {})["name"], "Táper de arroz")
        api.dispatch(self.conn, "DELETE", "/api/templates/%d" % t["id"], {}, {})
        self.assertNotIn(t["id"], [x["id"] for x in api.dispatch(self.conn, "GET", "/api/templates", {}, {})["templates"]])


class TestRelojEntrenosYSueno(Base):
    def test_detectados_descartar_asociar_importar(self):
        from salud import watch as W
        d = "2026-11-17"
        core._ensure_day(self.conn, d)
        p = {"exercise": [{"type": "70", "start_time": d + "T09:30:00+01:00", "end_time": d + "T10:40:00+01:00", "metadata": {"data_origin": "com.hevy", "id": "h"}, "title": "Pierna"},
                          {"type": "0", "start_time": d + "T09:31:00+01:00", "end_time": d + "T10:38:00+01:00", "metadata": {"data_origin": "com.huami", "id": "r"}},
                          {"type": "70", "start_time": d + "T18:45:00+01:00", "end_time": d + "T18:58:00+01:00", "metadata": {"data_origin": "com.huami", "id": "x"}}]}
        core.ingest_health(self.conn, p, "movil")
        g = W.detected(self.conn, d)
        self.assertEqual(len(g), 2)  # Hevy + reloj de la mañana = uno
        self.assertEqual([x["estado"] for x in g], ["pendiente", "pendiente"])
        W.resolve(self.conn, g[1]["id"], "descartar")
        core.ingest_health(self.conn, p, "movil")  # vuelve a llegar: sigue descartado
        self.assertEqual(W.detected(self.conn, d)[1]["estado"], "descartada")
        self.assertEqual(len(W.pending(self.conn, 30)), 0 if core.today() < d else len(W.pending(self.conn, 30)))
        wid = self.conn.execute("INSERT INTO workouts(date, start_time, duration_min, title) VALUES(?,?,?,?)", (d, "09:30", 70, "Pierna")).lastrowid
        self.assertEqual(W.detected(self.conn, d)[0]["estado"], "asociada")
        self.assertEqual(W.detected(self.conn, d)[0]["workout_id"], wid)
        W.resolve(self.conn, g[1]["id"], "recuperar")
        x = W.resolve(self.conn, g[1]["id"], "importar", {"kcal_netas": 80})
        self.assertEqual(x["estado"], "importada")
        self.assertEqual(self.conn.execute("SELECT kcal_net FROM activities WHERE date=?", (d,)).fetchone()[0], 80)

    def test_pulsaciones_y_sueno(self):
        from salud import watch as W
        from datetime import datetime
        core.set_setting(self.conn, "fecha_nacimiento", "2003-04-30")
        core.set_setting(self.conn, "altura_cm", "185"); core.set_setting(self.conn, "sexo", "H"); core.set_setting(self.conn, "peso_estimado_kg", "82")
        hr = [{"time": "2026-11-29T11:%02d:00+01:00" % m, "avg": 100 + (m % 10) * 6, "metadata": {"id": "h%d" % m}} for m in range(0, 60)]
        sl = [{"session_end_time": "2026-11-29T09:00:00+01:00", "duration_seconds": 7 * 3600,
               "stages": [{"stage": "4", "start_time": "2026-11-29T02:00:00+01:00", "end_time": "2026-11-29T05:00:00+01:00"},
                          {"stage": "5", "start_time": "2026-11-29T05:00:00+01:00", "end_time": "2026-11-29T06:00:00+01:00"},
                          {"stage": "6", "start_time": "2026-11-29T06:00:00+01:00", "end_time": "2026-11-29T09:00:00+01:00"}], "metadata": {"id": "s"}}]
        core.ingest_health(self.conn, {"heart_rate": hr, "sleep": sl, "total_calories": [{"calories": 600, "start_time": "2026-11-29T11:00:00+01:00", "end_time": "2026-11-29T11:59:00+01:00", "metadata": {"data_origin": "reloj"}}]}, "movil")
        x = W.window_hr(self.conn, datetime(2026, 11, 29, 11, 0), datetime(2026, 11, 29, 11, 59), agent_kcal=400)
        self.assertEqual(x["muestras"], 60); self.assertEqual(x["max"], 154); self.assertEqual(x["fc_max_ref"], 197)
        self.assertEqual(x["kcal"]["agente"], 400)
        self.assertLess(x["kcal"]["reloj"]["netas"], 600)  # las del reloj son totales: se les quita el reposo
        n = W.sleep_night(self.conn, "2026-11-29")
        self.assertEqual((n["inicio"], n["fin"], n["dormido_min"]), ("02:00", "09:00", 420))
        self.assertEqual(n["fases_min"]["deep"], 60)

    def test_pasos_del_entreno_y_dia_de_pulso(self):
        from salud import watch as W
        from datetime import datetime
        d = "2026-11-29"
        core.ingest_health(self.conn, {"steps": [{"count": 900, "start_time": d + "T11:00:00+01:00", "end_time": d + "T11:15:00+01:00"},
                                                 {"count": 300, "start_time": d + "T11:15:00+01:00", "end_time": d + "T11:30:00+01:00"}],
                                       "heart_rate": [{"time": d + "T11:%02d:00+01:00" % m, "avg": 120, "metadata": {"id": "p%d" % m}} for m in range(60)]}, "movil")
        self.assertEqual(W.window_steps(self.conn, datetime(2026, 11, 29, 11, 0), datetime(2026, 11, 29, 11, 20)), 1000)  # 900 + un tercio de 300
        self.conn.execute("INSERT INTO workouts(date, start_time, duration_min, title) VALUES(?,?,?,?)", (d, "11:00", 45, "Hyrox"))
        x = W.day_hr(self.conn, d)
        self.assertEqual(x["entrenos"], [{"inicio": "11:00", "fin": "11:45", "titulo": "Hyrox"}])
        self.assertEqual(x["muestras"], 60)
        self.assertIsNone(W.recovery_range(self.conn, 7)["ultimo"])  # sin noches: no hay recuperación

    def test_apunte_rapido_exacto_y_siesta(self):
        from salud import watch as W
        d = "2026-11-29"
        e = core.add_estimate(self.conn, {"date": d, "meal": "merienda", "name": "Raffaello", "kcal": 63, "exacto": True, "kcal_min": 50, "kcal_max": 80})
        self.assertEqual((e["quality"], e["kcal_min"], e["kcal_max"]), ("etiqueta", None, None))  # exacto: sin rango ni «estimado»
        e2 = core.add_estimate(self.conn, {"date": d, "meal": "cena", "name": "Ensaladilla", "kcal": 400})
        self.assertEqual(e2["quality"], "estimacion")
        st = [{"stage": "4", "start_time": d + "T02:00:00+01:00", "end_time": d + "T09:00:00+01:00"}]
        nap = [{"stage": "4", "start_time": d + "T15:10:00+01:00", "end_time": d + "T15:40:00+01:00"}]
        core.ingest_health(self.conn, {"sleep": [{"session_end_time": d + "T09:00:00+01:00", "duration_seconds": 7 * 3600, "stages": st, "metadata": {"id": "n"}},
                                                 {"session_end_time": d + "T15:40:00+01:00", "duration_seconds": 1800, "stages": nap, "metadata": {"id": "s"}}]}, "movil")
        n = W.sleep_night(self.conn, d)
        self.assertEqual((n["inicio"], n["fin"], n["dormido_min"]), ("02:00", "09:00", 420))  # la siesta no estira la noche
        self.assertEqual([(x["inicio"], x["fin"], x["minutos"]) for x in n["siestas"]], [("15:10", "15:40", 30)])
        # Una siesta larga (4 h) que acaba por la tarde sigue siendo siesta; y la que acaba pasadas las 18:00, también
        d2 = "2026-11-30"
        core.ingest_health(self.conn, {"sleep": [
            {"session_end_time": d2 + "T08:00:00+01:00", "duration_seconds": 7 * 3600, "metadata": {"id": "n2"}},
            {"session_end_time": d2 + "T18:30:00+01:00", "duration_seconds": 4 * 3600, "metadata": {"id": "s2"}}]}, "movil")
        n2 = W.sleep_night(self.conn, d2)
        self.assertEqual((n2["inicio"], n2["fin"]), ("01:00", "08:00"))
        self.assertEqual([(x["inicio"], x["fin"]) for x in n2["siestas"]], [("14:30", "18:30")])
        self.assertEqual(W.naps(self.conn, "2026-12-01"), [])  # no pasa al día siguiente

    def test_reloj_parado_tarde_y_pulso_completo(self):
        from salud import watch as W
        d = "2026-12-02"
        # Hevy 20:03–21:31 y el reloj parado tarde (21:59): cuenta lo de Hevy y se avisa de lo que sobra
        self.conn.execute("INSERT INTO workouts(date, start_time, duration_min, title) VALUES(?,?,?,?)", (d, "20:03", 88, "Pecho"))
        wid = self.conn.execute("SELECT id FROM workouts WHERE title='Pecho'").fetchone()[0]
        core.ingest_health(self.conn, {
            "exercise": [{"type": "70", "start_time": d + "T20:03:36+01:00", "end_time": d + "T21:59:08+01:00", "metadata": {"id": "z", "data_origin": "com.huami.watch.hmwatchmanager"}},
                         {"type": "70", "title": "Pecho", "start_time": d + "T20:03:55+01:00", "end_time": d + "T21:31:56+01:00", "metadata": {"id": "h", "data_origin": "com.hevy"}}],
            "heart_rate": [{"time": d + "T%02d:%02d:00+01:00" % divmod(20 * 60 + m, 60), "bpm": 130, "metadata": {"id": "f%d" % m}} for m in range(120)]}, "movil")
        x = W.workout_hr(self.conn, wid)
        self.assertEqual((x["inicio"], x["fin"]), ("20:03", "21:31"))
        self.assertEqual(x["recorte"], {"quien": "reloj", "min": 28})
        # Una carrera solo en el reloj justo después (22:05): es otro entreno, no se une sola al de Hevy
        core.ingest_health(self.conn, {"exercise": [{"type": "56", "start_time": d + "T22:05:00+01:00", "end_time": d + "T22:40:00+01:00",
                                                     "metadata": {"id": "run", "data_origin": "com.huami.watch.hmwatchmanager"}}]}, "movil")
        g = [x for x in W.detected(self.conn, d) if x["inicio"] == "22:05"][0]
        self.assertEqual((g["estado"], g["workout_id"]), ("pendiente", None))
        self.assertEqual(W.workout_hr(self.conn, wid)["fin"], "21:31")
        # Resolución completa: varias muestras del mismo registro (mismo id) se guardan todas
        core.ingest_health(self.conn, {"heart_rate": [{"time": d + "T23:00:%02d+01:00" % s_, "bpm": 90 + s_, "metadata": {"id": "r1"}} for s_ in (0, 15, 30, 45)]}, "movil")
        self.assertEqual(self.conn.execute("SELECT COUNT(*) FROM metric_samples WHERE kind='fc' AND start LIKE ?", (d + "T23:00%",)).fetchone()[0], 4)

    def test_dos_entrenos_seguidos(self):
        from salud import watch as W
        d = "2026-11-18"
        core._ensure_day(self.conn, d)
        s = lambda a, b, o, i: {"type": "56", "start_time": d + "T%s:00+01:00" % a, "end_time": d + "T%s:00+01:00" % b, "metadata": {"data_origin": o, "id": i}}
        core.ingest_health(self.conn, {"exercise": [s("10:00", "10:30", "com.hevy", "h1"), s("10:00", "10:29", "reloj", "r1"),
                                                     s("10:31", "11:30", "com.hevy", "h2"), s("10:32", "11:29", "reloj", "r2")]}, "movil")
        g = W.detected(self.conn, d)
        self.assertEqual(len(g), 2)  # correr y fuerza seguidos: dos entrenos, no uno
        w1 = self.conn.execute("INSERT INTO workouts(date, start_time, duration_min, title) VALUES(?,?,?,?)", (d, "10:00", 30, "Correr")).lastrowid
        w2 = self.conn.execute("INSERT INTO workouts(date, start_time, duration_min, title) VALUES(?,?,?,?)", (d, "10:31", 59, "Fuerza")).lastrowid
        self.assertEqual([x["workout_id"] for x in W.detected(self.conn, d)], [w1, w2])


class TestRonda7Dic(Base):
    def test_alcohol_deducido(self):
        g = core.guess_alcohol
        self.assertAlmostEqual(g("Pinta de cerveza", None, "568 ml"), 22.4, places=1)
        self.assertAlmostEqual(g("Caña", "2 cañas"), 15.8, places=1)
        self.assertIsNone(g("Cerveza sin alcohol", "1 lata"))
        self.assertIsNone(g("Patatas bravas", "media ración"))
        e = core.add_estimate(self.conn, {"date": D1, "meal": "otro", "name": "Heineken", "kcal": 139, "note": "lata de 330 ml"}, "web")
        self.assertAlmostEqual(e["alcohol_g"], 13.0, places=1)

    def test_convertir_en_producto(self):
        e = core.add_estimate(self.conn, {"date": D1, "meal": "cena", "name": "Croquetas caseras", "unit_label": "3 unidades",
                                          "kcal": 210, "protein_g": 6, "carbs_g": 18, "fat_g": 12}, "web")
        before = core.day_state(self.conn, D1)["totals"]["kcal"]
        r = core.entry_to_food(self.conn, e["id"], "web")
        self.assertEqual(r["entry"]["kind"], "producto")
        self.assertEqual(r["food"]["portions"][0]["label"], "1 unidad")
        self.assertAlmostEqual(r["food"]["portions"][0]["kcal"], 70, places=1)
        self.assertAlmostEqual(core.day_state(self.conn, D1)["totals"]["kcal"], before, places=0)
        e2 = core.add_estimate(self.conn, {"date": D1, "meal": "cena", "name": "Sidra", "unit_label": "~330 ml", "kcal": 150, "alcohol_g": 11.7}, "web")
        f2 = core.entry_to_food(self.conn, e2["id"], "web")["food"]
        self.assertAlmostEqual(f2["alcohol_pct"], 4.5, places=1)

    def test_suplemento_en_dia_cerrado(self):
        f = core.create_food(self.conn, {"name": "Creatina", "category": "Suplemento", "status": "etiqueta",
                                         "portions": [{"label": "1 cacito", "amount": 5, "unit": "g", "kcal": 0, "protein_g": 0, "carbs_g": 0, "fat_g": 0, "quality": "etiqueta", "is_default": True}]}, "web")
        self.add("Pollo asado", 100, "g")
        core.update_day(self.conn, D1, {"neat_kcal": 150, "steps": 5000, "weight_kg": 80}, "web")
        core.close_day(self.conn, D1, force=True)
        pk = [u for u in f["units"] if u["key"].startswith("p:")][0]["key"]
        e = core.add_entry(self.conn, {"date": D1, "meal": "otro", "food_id": f["id"], "unit_key": pk, "quantity": 1}, "web")
        core.delete_entry(self.conn, e["id"])
        with self.assertRaises(ClosedDayError):
            self.add("Pollo asado", 50, "g")

    def test_posponer_aviso(self):
        from datetime import datetime
        from salud import push as P
        r = P.action(self.conn, "pasos:2026-11-09", "luego", datetime(2026, 11, 9, 20, 0))
        self.assertEqual(r["pospuesto"], "21:00")
        self.assertIn("pasos:2026-11-09", P._snoozes(self.conn))
