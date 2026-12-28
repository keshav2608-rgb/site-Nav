FROM python:3.13-slim-bookworm AS runtime
WORKDIR /srv/backend
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 PATH="/srv/backend/.venv/bin:$PATH"
COPY backend/pyproject.toml backend/uv.lock ./
RUN pip install --no-cache-dir uv==0.13.15 && uv sync --locked --no-dev --no-cache && \
    useradd -m -u 10001 controller && install -d -o controller -g controller .local
FROM runtime AS api
COPY backend/ ./
USER controller
CMD ["uvicorn","app.main:app","--host","0.0.0.0","--port","8000","--no-access-log"]

FROM api AS worker
USER root
ENV HOME=/tmp
RUN apt-get update && apt-get install -y --no-install-recommends libatomic1 && rm -rf /var/lib/apt/lists/*
USER controller
CMD ["arq","app.workers.main.WorkerSettings"]

FROM runtime AS browser
ENV PLAYWRIGHT_BROWSERS_PATH=/opt/pw HOME=/tmp
RUN apt-get update && apt-get install -y --no-install-recommends libatomic1 && playwright install --with-deps chromium --only-shell && rm -rf /var/lib/apt/lists/*
USER controller
CMD ["playwright","run-server","--host","0.0.0.0","--port","3001","--allowed-hosts","browser:3001","--max-clients","8"]
