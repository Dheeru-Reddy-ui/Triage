"""Tests for the embedding and rerank endpoints, with stand-in models (nothing is downloaded).

Run from apps/ml: python -m unittest discover -s tests -t .
"""

from __future__ import annotations

import os
import unittest

from fastapi.testclient import TestClient

from triage_ml.app import MAX_ITEM, MAX_ITEMS, create_app
from triage_ml.retrieval import embedder_from_env, normalize, reranker_from_env

os.environ["HF_HUB_OFFLINE"] = "1"


class HashEmbedder:
    """Bag of words hashed into 16 dimensions; queries and documents alike."""

    name = "test/hash-embedder"

    def __init__(self) -> None:
        self.kinds: list[str] = []

    def embed(self, texts: list[str], kind: str) -> list[list[float]]:
        self.kinds.append(kind)
        out = []
        for t in texts:
            v = [0.0] * 16
            for w in t.lower().split():
                v[sum(map(ord, w)) % 16] += 1.0
            out.append(v)
        return out


class OverlapReranker:
    """Share of the query's words found in the text."""

    name = "test/overlap-reranker"

    def scores(self, query: str, texts: list[str]) -> list[float]:
        q = set(query.lower().split())
        return [len(q & set(t.lower().split())) / len(q) for t in texts]


class EndpointTest(unittest.TestCase):
    def setUp(self) -> None:
        self.embedder = HashEmbedder()
        self.client = TestClient(
            create_app(None, "no guard", 0.5, self.embedder, None, OverlapReranker(), None)
        )

    def test_embeds_to_unit_vectors_and_passes_the_kind(self) -> None:
        r = self.client.post(
            "/v1/embed", json={"texts": ["METHOD get_price.", "lv_price = 1."], "kind": "query"}
        )
        self.assertEqual(r.status_code, 200)
        body = r.json()
        self.assertEqual(body["model"], "test/hash-embedder")
        self.assertEqual(body["dim"], 16)
        for v in body["vectors"]:
            self.assertAlmostEqual(sum(x * x for x in v), 1.0, places=6)
        self.assertEqual(self.embedder.kinds, ["query"])

    def test_reranks(self) -> None:
        r = self.client.post(
            "/v1/rerank", json={"query": "apply campaign price", "texts": ["apply campaign", "get discount"]}
        )
        self.assertEqual(r.json(), {"scores": [2 / 3, 0.0], "model": "test/overlap-reranker"})

    def test_rejects_too_many_or_too_long_texts(self) -> None:
        self.assertEqual(
            self.client.post("/v1/embed", json={"texts": ["x"] * (MAX_ITEMS + 1)}).status_code, 422
        )
        self.assertEqual(
            self.client.post("/v1/embed", json={"texts": ["x" * (MAX_ITEM + 1)]}).status_code, 422
        )
        self.assertEqual(self.client.post("/v1/embed", json={"texts": []}).status_code, 422)
        self.assertEqual(self.client.post("/v1/rerank", json={"query": "", "texts": ["x"]}).status_code, 422)

    def test_reports_readiness(self) -> None:
        h = self.client.get("/healthz").json()
        self.assertEqual(h["embed"], {"ready": True, "model": "test/hash-embedder", "reason": None})
        self.assertEqual(h["rerank"]["ready"], True)


class WithoutModelsTest(unittest.TestCase):
    def test_answers_503_with_the_reason(self) -> None:
        client = TestClient(create_app(None, "no guard"))
        r = client.post("/v1/embed", json={"texts": ["x"]})
        self.assertEqual(r.status_code, 503)
        self.assertEqual(r.json()["detail"], "embeddings unavailable: no embedding model configured")
        self.assertEqual(client.post("/v1/rerank", json={"query": "q", "texts": ["x"]}).status_code, 503)
        self.assertEqual(client.get("/healthz").json()["embed"]["ready"], False)

    def test_loading_says_why_there_is_no_model(self) -> None:
        self.assertEqual(embedder_from_env({}), (None, "EMBED_MODEL is not set"))
        self.assertEqual(reranker_from_env({}), (None, "RERANK_MODEL is not set"))
        model, reason = embedder_from_env({"EMBED_MODEL": "./no-such-model-folder"})
        self.assertIsNone(model)
        self.assertRegex(reason or "", r"^\./no-such-model-folder could not be loaded \(\w+\)$")

    def test_normalize(self) -> None:
        self.assertEqual(normalize([3.0, 4.0]), [0.6, 0.8])
        self.assertEqual(normalize([0.0, 0.0]), [0.0, 0.0])


if __name__ == "__main__":
    unittest.main()
