import os
os.environ["TOKENIZERS_PARALLELISM"] = "false"

import sys
import time
import psycopg2
import redis as redis_client
from fastapi import FastAPI, Request, HTTPException
from pydantic import BaseModel
from app.celery_app import celery_app
from app.config import DATABASE_URL, REDIS_URL, REDIS_SSL_KWARGS
from app.logger import logger

app = FastAPI(title="RepoLens Ingestion Worker")

def _model_ready() -> bool:
    mod = sys.modules.get("app.tasks.ingest")
    return mod is not None and getattr(mod,"_model",None) is not None

@app.middleware("http")
async def log_requests(request: Request, call_next):
    start = time.time()
    response = await call_next(request)
    logger.info(
        "request",
        route=request.url.path,
        method=request.method,
        status=response.status_code,
        duration_ms=round((time.time() - start) * 1000, 2),
    )
    return response


@app.api_route("/", methods=["GET", "HEAD"])
def root():
    return {"service": "RepoLens Ingestion Worker", "status": "running", "health": "/health"}


@app.get("/health")
def health():
    status = {"postgres": "down", "redis": "down", "worker": "ok","model":"loaded" if _model_ready() else "not_loaded",}
    try:
        conn = psycopg2.connect(DATABASE_URL, connect_timeout=2)
        conn.close()
        status["postgres"] = "ok"
    except Exception as e:
        logger.error("postgres_health_failed", error=str(e))

    try:
        r = redis_client.Redis.from_url(
            REDIS_URL,
            socket_connect_timeout=5,
            **REDIS_SSL_KWARGS
        )
        r.ping()
        status["redis"] = "ok"
    except Exception as e:
        logger.error("redis_health_failed", error=str(e))

    return status


@app.get("/tasks/{task_id}")
def get_task_status(task_id: str):
    result = celery_app.AsyncResult(task_id)
    return {
        "task_id": task_id,
        "state": result.state,
        "result": result.result if result.ready() else None
    }


class IngestRequest(BaseModel):
    repo_id: str
    clone_url: str
    changed_files: list = None


@app.post("/ingest")
def start_ingest(req: IngestRequest):
    task = celery_app.send_task(
        "ingest_repo",
        args=[req.repo_id,req.clone_url,req.changed_files],
    )
    return {"task_id": task.id}

class OverviewRequest(BaseModel):
    repo_id: str


@app.post("/overview")
def request_overview(req: OverviewRequest):
    task = celery_app.send_task("start_overview", args=[req.repo_id])
    return {"task_id": task.id}


class EmbedRequest(BaseModel):
    text: str

@app.post("/embed")
def embed_text(req: EmbedRequest):
    from app.tasks.ingest import embed_texts
    return {"embedding": embed_texts([req.text])[0]}

class EmbedBatchRequest(BaseModel):
    texts: list[str]


@app.post("/embed_batch")
def embed_batch(req: EmbedBatchRequest, request: Request):
    """Used only by the Celery worker in this same container, so the model is
    loaded once (here) instead of twice. Refuses calls from outside."""
    if request.client is None or request.client.host not in ("127.0.0.1", "::1"):
        raise HTTPException(status_code=403, detail="forbidden")
    from app.tasks.ingest import embed_texts
    return {"embeddings": embed_texts(req.texts)}