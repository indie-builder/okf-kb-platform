.PHONY: help dev dev-server dev-worker dev-web dev-docreader dev-portless build build-cli-bin typecheck fmt fmt-check lint guard check migrate test-e2e test-e2e-system test-e2e-web test-e2e-agent bench eval-retrieval up up-prod up-portless down logs clean portless-list portless-doctor

COMPOSE := docker compose
COMPOSE_PROD := docker compose -f docker-compose.yml -f docker-compose.prod.yml

help:
	@echo "OKF Knowledge Base Platform - Makefile targets (Bun 1.5 native)"
	@echo ""
	@echo "Development:"
	@echo "  make dev             Run Bun API server + Web UI together"
	@echo "  make dev-server      Run Bun API server (SERVER_ROLE=all)"
	@echo "  make dev-worker      Run Bun background worker (SERVER_ROLE=worker)"
	@echo "  make dev-web         Run Vite Web UI dev server via Bun"
	@echo "  make dev-docreader   Run Python FastAPI docreader service (:8090)"
	@echo "  make dev-portless    Run Web, API & Docreader at named .localhost URLs via portless"
	@echo "  make portless-list   List active portless .localhost routes"
	@echo "  make portless-doctor Check local portless proxy & CA health"
	@echo ""
	@echo "Quality & Build:"
	@echo "  make fmt             Format repository with Bun 1.5 (bun fmt)"
	@echo "  make fmt-check       Verify formatting without modifying files"
	@echo "  make lint            Lint packages and apps with Bun 1.5 (bun lint)"
	@echo "  make guard           Run shift-left architectural guard invariants"
	@echo "  make typecheck       Typecheck all workspace packages and apps"
	@echo "  make build           Build all workspace packages and apps"
	@echo "  make build-cli-bin   Compile standalone okfkb binary (bun compile)"
	@echo "  make check           Run guard, fmt:check, lint, typecheck, and build"
	@echo "  make migrate         Apply versioned PostgreSQL migrations"
	@echo "  make test-e2e        Run unified end-to-end suite (system + web)"
	@echo "  make test-e2e-system Run backend/CLI/MCP system E2E suite"
	@echo "  make test-e2e-web    Run browser Web UI E2E suite"
	@echo "  make test-e2e-agent  Run live Antigravity Helium (high) browser E2E suite"
	@echo "  make bench           Run 300-page cold/warm/304 performance benchmark"
	@echo "  make eval-retrieval  Run 4-arm retrieval quality benchmark (MRR/nDCG)"
	@echo ""
	@echo "Docker Compose:"
	@echo "  make up              Start full stack (default single-process server)"
	@echo "  make up-prod         Start production topology (split API + Worker + PostgreSQL + Redis)"
	@echo "  make up-portless     Start Docker Compose behind portless .localhost routes"
	@echo "  make down            Stop and remove Docker Compose containers"
	@echo "  make logs            Tail Docker Compose service logs"
	@echo "  make clean           Remove build artifacts (dist/ and *.tsbuildinfo)"

dev:
	@trap 'kill 0' INT TERM; \
	bun run dev:server & \
	bun run dev:web & \
	wait

dev-server:
	bun run dev:server

dev-worker:
	bun run dev:worker

dev-web:
	bun run dev:web

dev-docreader:
	cd services/docreader && uv run --locked --extra parsers \
		uvicorn app.main:app --host 0.0.0.0 --port 8090 --reload

dev-portless:
	bun run dev:portless

portless-list:
	portless list

portless-doctor:
	portless doctor

fmt:
	bun run fmt

fmt-check:
	bun run fmt:check

lint:
	bun run lint

guard:
	bun run guard

typecheck:
	bun run typecheck

build:
	bun run build

build-cli-bin:
	bun run build:cli-bin

check:
	bun run check

migrate:
	bun run db:migrate

test-e2e:
	bun run test:e2e

test-e2e-system:
	bun run test:e2e:system

test-e2e-web:
	bun run test:e2e:web

test-e2e-agent:
	bun run test:e2e:agent

bench:
	bun run bench

eval-retrieval:
	bun run eval:retrieval

up:
	$(COMPOSE) up -d --build

up-prod:
	$(COMPOSE_PROD) up -d --build

up-portless:
	portless compose up

down:
	$(COMPOSE_PROD) down

logs:
	$(COMPOSE) logs -f --tail=200

clean:
	rm -rf dist packages/*/dist apps/*/dist packages/*/*.tsbuildinfo apps/*/*.tsbuildinfo
