PYTHON ?= python3
COMPOSE ?= docker compose

.PHONY: setup dev test lint migrate eval e2e
setup:
	$(PYTHON) scripts/setup.py
	$(COMPOSE) up -d --wait postgres redis
	cd backend && uv sync --locked && uv run playwright install chromium
	cd frontend && npm ci && npx playwright install chromium
dev:
	$(PYTHON) scripts/setup.py
	$(COMPOSE) up -d --wait --build
migrate:
	cd backend && uv run alembic upgrade head
test:
	cd backend && uv run pytest -c pyproject.toml tests ../tests ../evals
	cd frontend && npm test
lint:
	cd backend && uv run ruff check app tests ../tests ../evals ../scripts/verify_stack.py && uv run ruff format --check app tests ../tests ../evals ../scripts/verify_stack.py && uv run mypy --ignore-missing-imports --explicit-package-bases app
	cd frontend && npm run lint && npm run typecheck
eval:
	cd backend && uv run python ../evals/run.py
e2e:
	cd frontend && npm run e2e
