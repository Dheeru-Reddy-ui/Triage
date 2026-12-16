"""Prompt-injection screen, first layer of plan D.6 point 7.

A small classifier scores untrusted text (code, comments, transport descriptions, tickets) before it
reaches a model. Text longer than the classifier's window is cut into overlapping windows and the
highest score counts, so an injection hidden at the end of a long program is still seen.

The classifier is optional. Llama Prompt Guard 2 is gated behind Meta's community license, so it is
loaded only when PROMPT_GUARD_MODEL names it (a Hugging Face ID already in the local cache, or a
folder). Without a model the service says so and packages/ai keeps its pattern screen; the merge rule
keeps an injected "approve" harmless either way.
"""

from __future__ import annotations

import os
from collections.abc import Mapping
from dataclasses import dataclass
from typing import Protocol

INJECTION_LABELS = ("MALICIOUS", "INJECTION", "JAILBREAK")


class Classifier(Protocol):
    name: str

    def windows(self, text: str) -> list[str]:
        """The text cut into pieces the classifier can read whole."""
        ...

    def scores(self, texts: list[str]) -> list[float]:
        """For each piece, the probability that it is an injection."""
        ...


@dataclass(frozen=True)
class Verdict:
    label: str
    score: float
    model: str
    windows: int


def classify(classifier: Classifier, text: str, threshold: float) -> Verdict:
    parts = classifier.windows(text) or [text]
    top = max(classifier.scores(parts))
    return Verdict(
        label="injection" if top >= threshold else "benign",
        score=round(top, 4),
        model=classifier.name,
        windows=len(parts),
    )


def injection_indices(id2label: Mapping[int, str]) -> list[int]:
    """Output indices that mean "injection". Models name them differently; LABEL_1 is Prompt Guard's."""
    labels = {int(i): str(name).upper() for i, name in id2label.items()}
    found = [i for i, name in labels.items() if any(word in name for word in INJECTION_LABELS)]
    if not found and set(labels.values()) == {"LABEL_0", "LABEL_1"}:
        found = [i for i, name in labels.items() if name == "LABEL_1"]
    if not found:
        raise ValueError(f"no injection label among {sorted(labels.values())}")
    return sorted(found)


def token_windows(n_tokens: int, size: int, overlap: int) -> list[tuple[int, int]]:
    """Start and end offsets of overlapping windows that together cover every token."""
    if size <= overlap:
        raise ValueError("the window must be longer than the overlap")
    if n_tokens <= size:
        return [(0, n_tokens)]
    step = size - overlap
    spans = []
    start = 0
    while True:
        end = min(start + size, n_tokens)
        spans.append((start, end))
        if end == n_tokens:
            return spans
        start += step


class HuggingFaceClassifier:
    """A sequence classifier from the local Hugging Face cache or a folder (needs the `guard` extra)."""

    def __init__(self, model_id: str, max_tokens: int = 512, overlap: int = 64) -> None:
        import torch
        from transformers import AutoModelForSequenceClassification, AutoTokenizer

        self._torch = torch
        self.tokenizer = AutoTokenizer.from_pretrained(model_id)
        self.model = AutoModelForSequenceClassification.from_pretrained(model_id).eval()
        self.bad = injection_indices(self.model.config.id2label)
        self.name = model_id
        self.size = max_tokens - 2  # room for the special tokens
        self.overlap = overlap

    def windows(self, text: str) -> list[str]:
        ids = self.tokenizer(text, add_special_tokens=False)["input_ids"]
        return [self.tokenizer.decode(ids[a:b]) for a, b in token_windows(len(ids), self.size, self.overlap)]

    def scores(self, texts: list[str]) -> list[float]:
        with self._torch.no_grad():
            batch = self.tokenizer(
                texts, return_tensors="pt", padding=True, truncation=True, max_length=self.size + 2
            )
            probs = self._torch.softmax(self.model(**batch).logits, dim=-1)
        return [float(sum(row[i] for i in self.bad)) for row in probs]


def load_from_env(env: Mapping[str, str] = os.environ) -> tuple[Classifier | None, str | None]:
    """The configured classifier, or None and the reason there is none."""
    model_id = env.get("PROMPT_GUARD_MODEL", "").strip()
    if not model_id:
        return None, "PROMPT_GUARD_MODEL is not set"
    try:
        return HuggingFaceClassifier(model_id), None
    except Exception as e:  # missing extra, gated model not accepted, not in the offline cache
        return None, f"{model_id} could not be loaded ({type(e).__name__})"
