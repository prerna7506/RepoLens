#!/bin/sh

set -e

celery -A app.celery_app worker \
    --loglevel=info \
    --concurrency=1 \
    --max-tasks-per-child=100 \
    --soft-time-limit="${INGEST_SOFT_TIME_LIMIT:-1740}" \
    --time-limit="${INGEST_HARD_TIME_LIMIT:-1800}" &

exec uvicorn app.main:app --host 0.0.0.0 --port "${PORT:-8000}"