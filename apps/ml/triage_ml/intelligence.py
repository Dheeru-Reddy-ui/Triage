from typing import Annotated

from fastapi import FastAPI, HTTPException
from pydantic import BaseModel, Field

from .anomaly import analyze
from .risk import KEYS, MODEL, RiskModel


class Series(BaseModel):
    counts: list[Annotated[int, Field(ge=0, le=1000000)]] = Field(min_length=73, max_length=360)
    offsets: list[Annotated[int, Field(ge=72, lt=360)]] = Field(max_length=24)


class Features(BaseModel):
    features: dict[str, Annotated[float, Field(ge=0, le=1e12, allow_inf_nan=False)]]


def mount(app: FastAPI):
    model = RiskModel() if MODEL.is_file() else None

    @app.post("/v1/anomalies")
    def anomalies(body: Series):
        if any(n >= len(body.counts) for n in body.offsets):
            raise HTTPException(422, "Offset outside series")
        return analyze(body.counts, body.offsets)

    @app.post("/v1/risk")
    def risk(body: Features):
        if not model:
            raise HTTPException(503, "Risk artifact unavailable")
        if set(body.features) != set(KEYS):
            raise HTTPException(422, "Expected the complete feature schema")
        return {**model.score(body.features), "metrics": model.card["metrics"]}

    return model
