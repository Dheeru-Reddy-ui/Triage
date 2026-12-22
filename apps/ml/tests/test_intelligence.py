import unittest
from datetime import UTC, datetime

from fastapi.testclient import TestClient

from triage_ml.anomaly import analyze, generate, signal_batch
from triage_ml.app import create_app
from triage_ml.risk import KEYS, RiskModel


class IntelligenceTests(unittest.TestCase):
    def setUp(self):
        self.client = TestClient(create_app(None))

    def test_seasonality(self):
        for seed in range(10):
            self.assertFalse(analyze(generate(seed, 0), [168])["anomaly"])
            spike = analyze(generate(seed), [166, 168])
            self.assertTrue(spike["anomaly"])
            self.assertEqual(spike["peak"]["peak"], 173)
            self.assertEqual(len(spike["windows"]), 2)

    def test_signal_payload(self):
        end = datetime(2026, 12, 20, 17, 35, tzinfo=UTC)
        for kind in ["SM21", "ST22"]:
            batch = signal_batch(kind, "ZR_SD_PRICING", "K4P", end)
            self.assertEqual(batch["start"], "2026-12-13T12:00:00Z")
            self.assertEqual(batch["kind"], kind)
            self.assertEqual("line" in batch, kind == "ST22")
            self.assertTrue(analyze(batch["counts"], [])["anomaly"])

    def test_invalid_buckets(self):
        for counts in [[1] * 54, [-1] * 100]:
            self.assertEqual(
                self.client.post("/v1/anomalies", json={"counts": counts, "offsets": []}).status_code, 422
            )
        self.assertEqual(
            self.client.post("/v1/anomalies", json={"counts": generate(), "offsets": [220]}).status_code, 422
        )

    def test_inference(self):
        self.assertTrue(self.client.get("/healthz").json()["risk"]["ready"])
        f = dict.fromkeys(KEYS, 0)
        f["la"] = 150
        out = self.client.post("/v1/risk", json={"features": f}).json()
        self.assertLessEqual(out["lower"], out["p"])
        self.assertLessEqual(out["p"], out["upper"])
        self.assertEqual(len(out["drivers"]), 4)
        self.assertEqual(out["version"], RiskModel().card["version"])
        self.assertEqual(self.client.post("/v1/risk", json={"features": {}}).status_code, 422)

    def test_metrics(self):
        m = RiskModel().card["metrics"]
        self.assertGreaterEqual(m["auc"], 0.75)
        self.assertLessEqual(m["ece"], 0.05)
        self.assertLessEqual(abs(m["coverage"] - 0.90), 0.02)
