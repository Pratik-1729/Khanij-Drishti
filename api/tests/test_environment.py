import os
import tempfile
import unittest
from pathlib import Path

from api.app import notice
from api.app.connectors import MockStateSystems
from api.app.environment import MockEnvironmentSystems, assess
from api.app.leases import lease_features
from api.app.reconcile import reconcile
from api.app.risk import score

LEASES = {f["properties"]["lease_id"]: f["properties"] for f in lease_features()}
SYSTEMS = MockStateSystems(override_dir=Path("/nonexistent"))
ENV = MockEnvironmentSystems(override_dir=Path("/nonexistent"))


def recon_env(lid, env=ENV, officer=None):
    r = reconcile(LEASES[lid], "2024-01", "2025-12", SYSTEMS)
    r["environment"] = assess(LEASES[lid], r, env, officer_status=officer)
    return r


class EnvironmentTests(unittest.TestCase):
    def test_planted_vegetation_loss_is_flagged_and_stable_lease_is_not(self):
        e = recon_env("MH-GAD-ML-202")["environment"]
        self.assertIn("vegetation_loss_outside", e["flags"])
        self.assertIn("forest_loss_outside", e["flags"])
        self.assertIn("3.6 ha", e["detail"])
        for lid in ("MH-GAD-ML-203", "MH-NGP-ML-302"):
            e = recon_env(lid)["environment"]
            self.assertEqual(e["flags"], [], lid)
            self.assertEqual(e["value"], 0)

    def test_clearance_cases(self):
        self.assertIn("operating_without_valid_ec", recon_env("MH-CHD-ML-103")["environment"]["flags"])
        self.assertIn("cto_lapsed", recon_env("MH-NGP-ML-301")["environment"]["flags"])
        self.assertIn("ec_production_cap_exceeded", recon_env("MH-CHD-ML-102")["environment"]["flags"])
        self.assertIn("water_body_change", recon_env("MH-NGP-ML-303")["environment"]["flags"])

    def test_risk_factor_uses_environment_and_cites_sources(self):
        f = next(x for x in score(recon_env("MH-GAD-ML-202"))["factors"] if x["factor"] == "environmental_flag")
        self.assertGreater(f["points"], 0)
        self.assertIn("L5-MOCK-MH-GAD-ML-202", f["sources"])
        bare = reconcile(LEASES["MH-GAD-ML-202"], "2024-01", "2025-12", SYSTEMS)
        f0 = next(x for x in score(bare)["factors"] if x["factor"] == "environmental_flag")
        self.assertEqual(f0["points"], 0)

    def test_environment_never_raises_a_halt_alone(self):
        self.assertFalse(score(recon_env("MH-GAD-ML-202"))["halt_recommended"])

    def test_checklist_merges_officer_status(self):
        e = recon_env("MH-CHD-ML-101", officer={"EC-05": {"status": "complied", "note": "seen on site",
                                                          "officer": "DMO", "updated_at": None}})["environment"]
        by = {c["condition_id"]: c for c in e["checklist"]}
        self.assertEqual(by["EC-02"]["auto_status"], "fail")
        self.assertEqual(by["EC-05"]["auto_status"], "not_automated")
        self.assertEqual(by["EC-05"]["officer_status"], "complied")

    def test_csv_from_ai_engineer_replaces_mock(self):
        with tempfile.TemporaryDirectory() as d:
            Path(d, "env_change.csv").write_text(
                "lease_id,veg_loss_outside_ha,forest_loss_outside_ha,new_bare_outside_ha,water_change_ha,"
                "before_date,after_date,scenes,simulated\n"
                "MH-GAD-ML-203,2.5,0,1,0,2024-02-01,2025-12-01,S2A_x;S2B_y,false\n", encoding="utf-8")
            e = recon_env("MH-GAD-ML-203", env=MockEnvironmentSystems(Path(d)))["environment"]
        self.assertIn("vegetation_loss_outside", e["flags"])
        self.assertIn("S2A_x", e["sources"])
        self.assertFalse(e["change"]["simulated"])

    def test_vegetation_fact_in_both_languages(self):
        r = recon_env("MH-CHD-ML-101")
        f = next(x for x in notice.propose_facts(r, score(r)) if x["kind"] == "vegetation_loss_outside")
        self.assertIn("4.2 ha", f["statement_en"])
        self.assertIn("4.2 हेक्टर", f["statement_mr"])


@unittest.skipUnless(os.environ.get("TEST_DATABASE_URL")
                     and os.environ.get("TEST_DATABASE_URL") == os.environ.get("DATABASE_URL"),
                     "set TEST_DATABASE_URL and DATABASE_URL to the same scratch PostGIS database")
class EnvironmentPostgisTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        import psycopg
        from api.app import load
        from api.app.db import pool
        from api.app.migrations import apply_migrations
        app_dir = Path(load.__file__).parent
        with psycopg.connect(os.environ["TEST_DATABASE_URL"]) as conn, conn.cursor() as cur:
            cur.execute((app_dir / "schema.sql").read_text(encoding="utf-8"))
            load.load_aois(cur)
            load.load_leases(cur)
            cur.execute("""INSERT INTO layers (layer_id, aoi_id, kind, title, path, overlay) VALUES
                ('MH_Chandrapur_coal:fig:MH_Chandrapur_coal_S1_activity_heatmap', 'MH_Chandrapur_coal',
                 'figure_s1', 'S1 activity heatmap', '09_derived_products/x.png', false),
                ('MH_Chandrapur_coal:s2:x', 'MH_Chandrapur_coal', 's2_truecolor', 'S2', 'y.png', true)""")
            conn.commit()
        pool.open()
        apply_migrations()

    def test_routes(self):
        from fastapi import HTTPException
        from api.app import main
        env = main.lease_environment("MH-GAD-ML-202")
        self.assertIn("vegetation_loss_outside", env["flags"])
        row = main.ec_checklist_update("MH-GAD-ML-202", "EC-05",
                                       main.ChecklistUpdate(officer="DMO Gadchiroli", status="not_complied",
                                                            note="No green belt on the east side"))
        self.assertEqual(row["officer_status"], "not_complied")
        risk = main.lease_risk("MH-GAD-ML-202")
        self.assertGreater(next(f for f in risk["factors"] if f["factor"] == "environmental_flag")["points"], 0)
        with self.assertRaises(HTTPException) as cm:
            main.ec_checklist_update("MH-GAD-ML-202", "EC-99", main.ChecklistUpdate(officer="x", status="complied"))
        self.assertEqual(cm.exception.status_code, 404)
        sar = main.sar_layers(aoi="MH_Chandrapur_coal")
        self.assertEqual(sar["count"], 1)
        self.assertEqual(sar["layers"][0]["product"], "activity_heatmap")
        self.assertTrue(sar["preliminary"])


if __name__ == "__main__":
    unittest.main()
