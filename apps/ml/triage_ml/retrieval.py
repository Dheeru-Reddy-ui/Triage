"""Embeddings and reranking for hybrid code search (plan P4: Qwen3-Embedding-0.6B and
Qwen3-Reranker-0.6B on the CPU).

Both models are optional and loaded only when EMBED_MODEL / RERANK_MODEL name them (a Hugging Face
ID already in the local cache, or a folder). Without them packages/ai searches with BM25 alone, so
retrieval degrades instead of failing.
"""

from __future__ import annotations

import math
import os
from collections.abc import Mapping
from typing import Literal, Protocol

Kind = Literal["query", "document"]

QUERY_TASK = "Given a question about SAP ABAP code, retrieve the code that answers it"
RERANK_TASK = "Judge whether the ABAP code is relevant to the question about a change"


class Embedder(Protocol):
    name: str

    def embed(self, texts: list[str], kind: Kind) -> list[list[float]]:
        """One unit-length vector per text."""
        ...


class Reranker(Protocol):
    name: str

    def scores(self, query: str, texts: list[str]) -> list[float]:
        """For each text, the probability that it answers the query."""
        ...


def normalize(v: list[float]) -> list[float]:
    n = math.sqrt(sum(x * x for x in v))
    return [x / n for x in v] if n > 0 else v


class Qwen3Embedder:
    """Qwen3-Embedding: last-token pooling over left-padded input; queries carry an instruction."""

    def __init__(self, model_id: str, max_tokens: int = 1024, batch: int = 16) -> None:
        import torch
        from transformers import AutoModel, AutoTokenizer

        self._torch = torch
        self.tokenizer = AutoTokenizer.from_pretrained(model_id, padding_side="left")
        self.model = AutoModel.from_pretrained(model_id).eval()
        self.name = model_id
        self.max_tokens = max_tokens
        self.batch = batch

    def embed(self, texts: list[str], kind: Kind) -> list[list[float]]:
        if kind == "query":
            texts = [f"Instruct: {QUERY_TASK}\nQuery:{t}" for t in texts]
        out: list[list[float]] = []
        with self._torch.no_grad():
            for i in range(0, len(texts), self.batch):
                enc = self.tokenizer(
                    texts[i : i + self.batch],
                    padding=True,
                    truncation=True,
                    max_length=self.max_tokens,
                    return_tensors="pt",
                )
                hidden = self.model(**enc).last_hidden_state
                # Left padding puts every sequence's last token in the last position.
                last = self._torch.nn.functional.normalize(hidden[:, -1], p=2, dim=1)
                out.extend(last.tolist())
        return out


class Qwen3Reranker:
    """Qwen3-Reranker: a causal LM asked for "yes" or "no"; the score is P(yes)."""

    PREFIX = (
        "<|im_start|>system\nJudge whether the Document meets the requirements based on the Query and "
        'the Instruct provided. Note that the answer can only be "yes" or "no".<|im_end|>\n<|im_start|>user\n'
    )
    SUFFIX = "<|im_end|>\n<|im_start|>assistant\n<think>\n\n</think>\n\n"

    def __init__(self, model_id: str, max_tokens: int = 2048) -> None:
        import torch
        from transformers import AutoModelForCausalLM, AutoTokenizer

        self._torch = torch
        self.tokenizer = AutoTokenizer.from_pretrained(model_id, padding_side="left")
        self.model = AutoModelForCausalLM.from_pretrained(model_id).eval()
        self.yes = self.tokenizer.convert_tokens_to_ids("yes")
        self.no = self.tokenizer.convert_tokens_to_ids("no")
        self.name = model_id
        self.max_tokens = max_tokens

    def scores(self, query: str, texts: list[str]) -> list[float]:
        prompts = [
            f"{self.PREFIX}<Instruct>: {RERANK_TASK}\n<Query>: {query}\n<Document>: {t}{self.SUFFIX}"
            for t in texts
        ]
        with self._torch.no_grad():
            enc = self.tokenizer(
                prompts, padding=True, truncation=True, max_length=self.max_tokens, return_tensors="pt"
            )
            logits = self.model(**enc).logits[:, -1, :]
            pair = self._torch.stack([logits[:, self.no], logits[:, self.yes]], dim=1)
            return self._torch.softmax(pair, dim=1)[:, 1].tolist()


def _load(env: Mapping[str, str], var: str, cls: type) -> tuple[object | None, str | None]:
    model_id = env.get(var, "").strip()
    if not model_id:
        return None, f"{var} is not set"
    try:
        return cls(model_id), None
    except Exception as e:  # not in the offline cache, missing extra, out of memory
        return None, f"{model_id} could not be loaded ({type(e).__name__})"


def embedder_from_env(env: Mapping[str, str] = os.environ) -> tuple[Embedder | None, str | None]:
    return _load(env, "EMBED_MODEL", Qwen3Embedder)  # type: ignore[return-value]


def reranker_from_env(env: Mapping[str, str] = os.environ) -> tuple[Reranker | None, str | None]:
    return _load(env, "RERANK_MODEL", Qwen3Reranker)  # type: ignore[return-value]
