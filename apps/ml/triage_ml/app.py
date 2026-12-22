"""HTTP API of the ML service: the injection screen (P3) and embeddings and reranking for code search
(P4). Every model is optional; an endpoint without its model answers 503 and the caller degrades.

Run: uvicorn triage_ml.app:from_env --factory --port 8042
"""

from __future__ import annotations

import os
from dataclasses import asdict
from typing import Literal

from fastapi import FastAPI, HTTPException
from pydantic import BaseModel, Field

from .guard import Classifier, classify, load_from_env
from .intelligence import mount
from .retrieval import Embedder, Kind, Reranker, embedder_from_env, normalize, reranker_from_env

MAX_TEXT = 200_000
MAX_ITEMS = 256
MAX_ITEM = 20_000


class GuardRequest(BaseModel):
    text: str = Field(max_length=MAX_TEXT)


class GuardResponse(BaseModel):
    label: Literal["benign", "injection"]
    score: float
    model: str
    windows: int


class EmbedRequest(BaseModel):
    texts: list[str] = Field(min_length=1, max_length=MAX_ITEMS)
    kind: Kind = "document"


class EmbedResponse(BaseModel):
    vectors: list[list[float]]
    model: str
    dim: int


class RerankRequest(BaseModel):
    query: str = Field(min_length=1, max_length=MAX_ITEM)
    texts: list[str] = Field(min_length=1, max_length=MAX_ITEMS)


class RerankResponse(BaseModel):
    scores: list[float]
    model: str


def _too_long(texts: list[str]) -> None:
    if any(len(t) > MAX_ITEM for t in texts):
        raise HTTPException(status_code=422, detail=f"each text may have at most {MAX_ITEM} characters")


def create_app(
    classifier: Classifier | None,
    reason: str | None = None,
    threshold: float = 0.5,
    embedder: Embedder | None = None,
    embed_reason: str | None = "no embedding model configured",
    reranker: Reranker | None = None,
    rerank_reason: str | None = "no reranking model configured",
) -> FastAPI:
    app = FastAPI(title="TRiage ML", version="0.0.0", docs_url=None, redoc_url=None)
    risk_model = mount(app)

    def state(model: object | None, why: str | None) -> dict:
        return {
            "ready": model is not None,
            "model": getattr(model, "name", None),
            "reason": None if model else why,
        }

    @app.get("/healthz")
    def healthz() -> dict:
        return {
            "status": "ok",
            "risk": {
                "ready": risk_model is not None,
                "version": risk_model.card["version"] if risk_model else None,
            },
            "guard": {
                "ready": classifier is not None,
                "model": classifier.name if classifier else None,
                "threshold": threshold,
                "reason": reason,
            },
            "embed": state(embedder, embed_reason),
            "rerank": state(reranker, rerank_reason),
        }

    @app.post("/v1/embed", response_model=EmbedResponse)
    def embed(body: EmbedRequest) -> EmbedResponse:
        if embedder is None:
            raise HTTPException(status_code=503, detail=f"embeddings unavailable: {embed_reason}")
        _too_long(body.texts)
        vectors = [normalize(v) for v in embedder.embed(body.texts, body.kind)]
        return EmbedResponse(vectors=vectors, model=embedder.name, dim=len(vectors[0]) if vectors else 0)

    @app.post("/v1/rerank", response_model=RerankResponse)
    def rerank(body: RerankRequest) -> RerankResponse:
        if reranker is None:
            raise HTTPException(status_code=503, detail=f"reranking unavailable: {rerank_reason}")
        _too_long(body.texts)
        return RerankResponse(scores=reranker.scores(body.query, body.texts), model=reranker.name)

    @app.post("/v1/guard", response_model=GuardResponse)
    def guard(body: GuardRequest) -> GuardResponse:
        if classifier is None:
            # packages/ai falls back to its pattern screen on any non-200 answer.
            raise HTTPException(status_code=503, detail=f"injection screen unavailable: {reason}")
        return GuardResponse(**asdict(classify(classifier, body.text, threshold)))

    return app


def from_env() -> FastAPI:
    classifier, reason = load_from_env()
    embedder, embed_reason = embedder_from_env()
    reranker, rerank_reason = reranker_from_env()
    return create_app(
        classifier,
        reason,
        float(os.environ.get("PROMPT_GUARD_THRESHOLD", "0.5")),
        embedder,
        embed_reason,
        reranker,
        rerank_reason,
    )
