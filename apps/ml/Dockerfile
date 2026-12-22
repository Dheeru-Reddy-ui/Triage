# syntax=docker/dockerfile:1.7
# Build from the repo root: docker build -f apps/ml/Dockerfile .
# The injection-screen model is not baked in. Prompt Guard 2 is gated: accept Meta's license on
# Hugging Face, put the model in the `models` volume (HF cache layout), set PROMPT_GUARD_MODEL, and
# build with --build-arg WITH_GUARD=true to add transformers and CPU torch.
FROM python:3.12-slim
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 HF_HOME=/models HF_HUB_OFFLINE=1
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends libgomp1 && rm -rf /var/lib/apt/lists/*
COPY apps/ml/pyproject.toml ./
COPY apps/ml/triage_ml ./triage_ml
ARG WITH_GUARD=false
RUN pip install --no-cache-dir . \
 && if [ "$WITH_GUARD" = "true" ]; then \
      pip install --no-cache-dir --index-url https://download.pytorch.org/whl/cpu torch \
      && pip install --no-cache-dir ".[guard]"; \
    fi
USER nobody
EXPOSE 8042
HEALTHCHECK --interval=30s --timeout=3s CMD python -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8042/healthz', timeout=2)"
CMD ["uvicorn", "triage_ml.app:from_env", "--factory", "--host", "0.0.0.0", "--port", "8042"]
