import os
import shutil
import hashlib
import tempfile
import json
import importlib
import base64
import time

import git
import psycopg2
from psycopg2.extras import execute_values
from tree_sitter import Language, Parser
import tree_sitter_javascript as tsjavascript
import tree_sitter_typescript as tstypescript
from cryptography.hazmat.primitives.ciphers.aead import AESGCM

from app.celery_app import celery_app
from app.config import DATABASE_URL, REDIS_URL, REDIS_SSL_KWARGS
from app.logger import logger
from celery.exceptions import SoftTimeLimitExceeded

import redis as redis_client

# ── Lazy load model ────────────────────────────────────────
EMBED_MODEL_NAME = "BAAI/bge-small-en-v1.5"
_model = None

EMBED_TASK_BATCH = int(os.getenv("EMBED_TASK_BATCH", "128"))
# Texts fed to the model at once. Lower = less memory.
EMBED_MODEL_BATCH = int(os.getenv("EMBED_MODEL_BATCH", "16"))

TOKEN_ENCRYPTION_KEY = os.getenv("TOKEN_ENCRYPTION_KEY")

def get_model():
    global _model
    if _model is None:
        TextEmbedding = importlib.import_module("fastembed").TextEmbedding
        logger.info("loading_embedding_model", model = EMBED_MODEL_NAME)
        _model = TextEmbedding(EMBED_MODEL_NAME,threads=1)
    return _model

def embed_texts(texts):
    model = get_model()
    return [vector.tolist() for vector in model.embed(list(texts), batch_size=EMBED_MODEL_BATCH)]

# The model lives in the web process (uvicorn). The Celery worker asks it for
# embeddings over localhost instead of loading a second copy of the model.
EMBED_SERVICE_URL = os.getenv(
    "EMBED_SERVICE_URL", f"http://127.0.0.1:{os.getenv('PORT', '8000')}"
)


def embed_texts_via_web(texts):
    import requests
    last_err = None
    for attempt in range(5):
        try:
            resp = requests.post(
                f"{EMBED_SERVICE_URL}/embed_batch",
                json={"texts": list(texts)},
                timeout=600,
            )
            resp.raise_for_status()
            return resp.json()["embeddings"]
        except requests.RequestException as e:
            # e.g. uvicorn still starting up after a restart
            last_err = e
            logger.warning("embed_service_retry", attempt=attempt + 1, error=str(e))
            time.sleep(5 * (attempt + 1))
    raise RuntimeError(f"embedding service unavailable: {last_err}")


# ── Tree-sitter languages ──────────────────────────────────
JS_LANGUAGE = Language(tsjavascript.language(), "javascript")
TS_LANGUAGE = Language(tstypescript.language_typescript(), "typescript")

# ── Redis for embedding cache ──────────────────────────────
redis = redis_client.Redis.from_url(
    REDIS_URL,
    decode_responses=True,
    **REDIS_SSL_KWARGS
)

CACHE_TTL_SECONDS = 86400 * 7  # 7 days

# ── File-type configuration ────────────────────────────────
ALLOWED_EXTENSIONS = {
    ".ts": "typescript",
    ".tsx": "typescript",
    ".js": "javascript",
    ".jsx": "javascript",
    ".mjs": "javascript",
    ".cjs": "javascript",
    ".py": "python",
    ".html": "html",
    ".htm": "html",
    ".css": "css",
    ".scss": "css",
    ".json": "json",
    ".md": "markdown",
    ".yml": "yaml",
    ".yaml": "yaml",
    ".java": "java",
    ".go": "go",
    ".rb": "ruby",
    ".php": "php",
    ".c": "c",
    ".h": "c",
    ".cpp": "cpp",
    ".hpp": "cpp",
    ".rs": "rust",
    ".sql": "sql",
    ".sh": "shell",
    ".vue": "vue",
}

# Languages that have a Tree-sitter grammar wired up above — everything
# else falls back to generic line-block chunking (chunk_generic()).
AST_SUPPORTED_LANGUAGES = {"javascript", "typescript"}

# Suffixes to always skip regardless of extension match (tests, minified,
# lockfiles, sourcemaps — low value / noisy / huge).
SKIP_SUFFIXES = (
    ".spec.ts", ".test.ts", ".test.js", ".test.tsx", ".test.jsx",
    ".min.js", ".min.css", ".map",
)
SKIP_FILENAMES = {
    "package-lock.json", "yarn.lock", "pnpm-lock.yaml", "poetry.lock",
}


def get_language(filename: str):
    """Return the language label for a filename, or None if unsupported.
    Checked longest-extension-first so e.g. '.test.ts' style suffix
    exclusions aren't defeated by the plain '.ts' match."""
    for ext in sorted(ALLOWED_EXTENSIONS, key=len, reverse=True):
        if filename.endswith(ext):
            return ALLOWED_EXTENSIONS[ext]
    return None


# ── Helpers ────────────────────────────────────────────────
def get_db():
    return psycopg2.connect(DATABASE_URL)

def sha256(content: str) -> str:
    return hashlib.sha256(content.encode()).hexdigest()


def chunk_generic(code: str, max_lines: int = 150, overlap: int = 20):
    """Fallback chunker for any language without a Tree-sitter grammar.
    Splits the file into overlapping line-blocks so large files (e.g. long
    HTML templates, big JSON configs) still fit within embedding/context
    limits, while small files are stored as a single chunk."""
    lines = code.split("\n")
    chunks = []

    if len(lines) <= max_lines:
        if code.strip():
            chunks.append({
                "type": "block",
                "name": "file",
                "content": code,
                "start_line": 1,
                "end_line": len(lines),
                "parent_id": None,
            })
        return chunks

    step = max(max_lines - overlap, 1)
    i = 0
    while i < len(lines):
        block_lines = lines[i:i + max_lines]
        content = "\n".join(block_lines)
        if content.strip():
            chunks.append({
                "type": "block",
                "name": f"lines_{i + 1}-{min(i + max_lines, len(lines))}",
                "content": content,
                "start_line": i + 1,
                "end_line": min(i + max_lines, len(lines)),
                "parent_id": None,
            })
        i += step

    return chunks


def parse_ast(code: str, language: str):
    """Extract chunks from code using Tree-sitter AST (JS/TS only)."""
    parser = Parser()
    if language == "typescript":
        parser.set_language(TS_LANGUAGE)
    else:
        parser.set_language(JS_LANGUAGE)

    tree = parser.parse(bytes(code, "utf8"))
    chunks = []

    def node_text(node):
        return code[node.start_byte:node.end_byte]

    def get_name(node):
        for child in node.children:
            if child.type in ("identifier", "property_identifier"):
                return node_text(child)
        return "anonymous"

    def walk(node, parent_id=None):
        chunk_type = None

        if node.type in (
            "function_declaration",
            "function_expression",
            "generator_function_declaration"
        ):
            chunk_type = "function"

        elif node.type == "class_declaration":
            chunk_type = "class"

        elif node.type == "method_definition":
            chunk_type = "method"

        elif node.type == "import_statement":
            chunk_type = "import"

        elif node.type == "arrow_function":
            parent = node.parent
            if parent and parent.type == "variable_declarator":
                chunk_type = "function"

        elif node.type == "variable_declaration":
            for child in node.children:
                if child.type == "variable_declarator":
                    for grandchild in child.children:
                        if grandchild.type in (
                            "function_expression",
                            "arrow_function",
                            "object_expression"
                        ):
                            chunk_type = "function"

        if chunk_type:
            content = node_text(node)
            if len(content.strip()) > 30:
                chunks.append({
                    "type": chunk_type,
                    "name": get_name(node),
                    "content": content,
                    "start_line": node.start_point[0] + 1,
                    "end_line": node.end_point[0] + 1,
                    "parent_id": parent_id
                })

        for child in node.children:
            walk(child, parent_id)

    walk(tree.root_node)

    # Fallback: if no chunks found store whole file as one chunk
    if not chunks and len(code.strip()) > 50:
        chunks.append({
            "type": "function",
            "name": "module",
            "content": code[:3000],
            "start_line": 1,
            "end_line": code.count('\n') + 1,
            "parent_id": None
        })

    return chunks


def parse_file(code: str, language: str):
    """Dispatch to AST parsing for JS/TS, generic line-block chunking
    for everything else."""
    if language in AST_SUPPORTED_LANGUAGES:
        return parse_ast(code, language)
    return chunk_generic(code)


def mark_repo_failed(repo_id: str):
    try:
        fail_db = psycopg2.connect(DATABASE_URL)
        fail_cur = fail_db.cursor()
        fail_cur.execute("UPDATE repos SET status = %s WHERE id = %s", ("failed", repo_id))
        fail_db.commit()
        fail_db.close()
    except Exception as inner_e:
        logger.error("failed_to_mark_repo_failed", error=str(inner_e), repo_id=repo_id)


def write_cache_for_finished_files(cur, db, file_ids):
    """For files whose chunks are now all embedded: cache chunks + vectors in
    Redis (so a re-index of unchanged files is instant) and mark them embedded."""
    if not file_ids:
        return
    cur.execute(
        """SELECT f.id, f.content_hash FROM files f
           WHERE f.id = ANY(%s::uuid[])
             AND NOT EXISTS (
               SELECT 1 FROM chunks c
               LEFT JOIN embeddings e ON e.chunk_id = c.id
               WHERE c.file_id = f.id AND e.chunk_id IS NULL
             )""",
        (list(file_ids),)
    )
    for file_id, content_hash in cur.fetchall():
        cur.execute(
            """SELECT c.type, c.name, c.content, c.start_line, c.end_line,
                      e.embedding::text
               FROM chunks c JOIN embeddings e ON e.chunk_id = c.id
               WHERE c.file_id = %s
               ORDER BY c.start_line""",
            (file_id,)
        )
        payload = [
            {
                "type": t, "name": n, "content": content,
                "start_line": s, "end_line": e_line,
                "vector": json.loads(vec_text),
            }
            for t, n, content, s, e_line, vec_text in cur.fetchall()
        ]
        if payload and content_hash:
            try:
                redis.setex(
                    f"embed:cache:{content_hash}",
                    CACHE_TTL_SECONDS,
                    json.dumps(payload)
                )
            except Exception as cache_err:
                # The cache is only an optimisation — never fail indexing for it
                logger.warning("cache_write_failed", error=str(cache_err))
        cur.execute(
            "UPDATE files SET index_status = 'embedded' WHERE id = %s",
            (file_id,)
        )
    db.commit()


# ── Task 1: clone + parse, then hand off to the embedding tasks ──
@celery_app.task(bind=True, name="ingest_repo")
def ingest_repo(self, repo_id: str, github_url: str, changed_files: list = None):
    """Clones and chunks the repo, then queues embed_repo_batch."""
    tmp_dir = None
    db = None

    try:
        db = get_db()
        cur = db.cursor()

        is_delta = changed_files is not None and len(changed_files) > 0
        logger.info("ingestion_started", repo_id=repo_id, delta=is_delta)

        self.update_state(state="CLONING")
        cur.execute(
            "UPDATE repos SET status = %s WHERE id = %s",
            ("cloning", repo_id)
        )
        db.commit()

        tmp_dir = tempfile.mkdtemp()
        token = get_github_token(cur, repo_id)
        repo = clone_repo(github_url, tmp_dir, token)
        commit_sha = repo.head.commit.hexsha

        # Full re-index: clear old chunks first, otherwise every re-index
        # inserts a second copy of every chunk.
        if not is_delta:
            cur.execute(
                """DELETE FROM embeddings WHERE chunk_id IN (
                     SELECT c.id FROM chunks c
                     JOIN files f ON f.id = c.file_id
                     WHERE f.repo_id = %s
                   )""",
                (repo_id,)
            )
            cur.execute(
                "DELETE FROM chunks WHERE file_id IN (SELECT id FROM files WHERE repo_id = %s)",
                (repo_id,)
            )
            db.commit()

        self.update_state(state="PARSING")
        cur.execute(
            "UPDATE repos SET status = %s WHERE id = %s",
            ("parsing", repo_id)
        )
        db.commit()

        walked_total = 0
        skipped_no_language = 0
        skipped_filename_or_suffix = 0
        skipped_empty_or_unreadable = 0
        skipped_too_large = 0
        chunks_created = 0

        for root, dirs, files in os.walk(tmp_dir):
            dirs[:] = [
                d for d in dirs
                if d not in ["node_modules", ".git", "dist", "build", ".angular",
                             "__pycache__", ".next", "venv", ".venv", "vendor"]
            ]

            for filename in files:
                walked_total += 1

                if filename in SKIP_FILENAMES:
                    skipped_filename_or_suffix += 1
                    continue
                if filename.endswith(SKIP_SUFFIXES):
                    skipped_filename_or_suffix += 1
                    continue

                language = get_language(filename)
                if language is None:
                    skipped_no_language += 1
                    continue

                filepath = os.path.join(root, filename)
                rel_path = os.path.relpath(filepath, tmp_dir).replace("\\", "/")

                if is_delta and rel_path not in changed_files:
                    continue

                try:
                    with open(filepath, "r", encoding="utf-8", errors="ignore") as f:
                        content = f.read()
                except Exception:
                    skipped_empty_or_unreadable += 1
                    continue

                if not content.strip():
                    skipped_empty_or_unreadable += 1
                    continue

                if len(content) > 2_000_000:
                    logger.warning("file_too_large_skipped", path=rel_path)
                    skipped_too_large += 1
                    continue

                content_hash = sha256(content)
                size_bytes = len(content.encode("utf-8"))

                if is_delta:
                    cur.execute(
                        """DELETE FROM chunks WHERE file_id IN (
                           SELECT id FROM files WHERE repo_id = %s AND path = %s
                        )""",
                        (repo_id, rel_path)
                    )
                    db.commit()

                cur.execute(
                    """INSERT INTO files
                       (repo_id, path, content_hash, language, index_status, size_bytes)
                       VALUES (%s, %s, %s, %s, 'pending', %s)
                       ON CONFLICT DO NOTHING
                       RETURNING id""",
                    (repo_id, rel_path, content_hash, language, size_bytes)
                )
                row = cur.fetchone()
                if row is None:
                    cur.execute(
                        "SELECT id FROM files WHERE repo_id = %s AND path = %s",
                        (repo_id, rel_path)
                    )
                    row = cur.fetchone()
                    cur.execute(
                        "UPDATE files SET content_hash = %s, size_bytes = %s WHERE id = %s",
                        (content_hash, size_bytes, row[0])
                    )

                file_id = str(row[0])
                db.commit()

                # ── Cache hit: chunks + vectors already known, no embedding needed
                cached = None
                try:
                    cached = redis.get(f"embed:cache:{content_hash}")
                except Exception as cache_err:
                    logger.warning("cache_read_failed", error=str(cache_err))

                if cached:
                    try:
                        cached_data = json.loads(cached)
                        if not isinstance(cached_data, list):
                            raise ValueError("cached payload is not a list")
                    except (json.JSONDecodeError, ValueError):
                        logger.warning("cache_payload_invalid", path=rel_path)
                        cached_data = None

                    if cached_data is not None:
                        for c in cached_data:
                            cur.execute(
                                """INSERT INTO chunks
                                   (file_id, type, name, content, start_line, end_line)
                                   VALUES (%s, %s, %s, %s, %s, %s)
                                   RETURNING id""",
                                (file_id, c["type"], c["name"], c["content"],
                                 c["start_line"], c["end_line"])
                            )
                            new_chunk_id = cur.fetchone()[0]
                            cur.execute(
                                """INSERT INTO embeddings (chunk_id, embedding, model_name)
                                   VALUES (%s, %s, %s)""",
                                (new_chunk_id, c["vector"], EMBED_MODEL_NAME)
                            )
                        cur.execute(
                            "UPDATE files SET index_status = 'embedded' WHERE id = %s",
                            (file_id,)
                        )
                        db.commit()
                        continue

                # ── Cache miss: store chunks now, embed them in the batch tasks
                chunks = parse_file(content, language)
                if not chunks:
                    continue

                execute_values(
                    cur,
                    """INSERT INTO chunks
                       (file_id, type, name, content, start_line, end_line)
                       VALUES %s""",
                    [
                        (file_id, ch["type"], ch["name"], ch["content"],
                         ch["start_line"], ch["end_line"])
                        for ch in chunks
                    ]
                )
                cur.execute(
                    "UPDATE files SET index_status = 'chunked' WHERE id = %s",
                    (file_id,)
                )
                db.commit()
                chunks_created += len(chunks)

        self.update_state(state="EMBEDDING")
        cur.execute(
            "UPDATE repos SET status = %s WHERE id = %s",
            ("embedding", repo_id)
        )
        db.commit()

        logger.info(
            "parsing_complete",
            repo_id=repo_id,
            walked_total=walked_total,
            skipped_no_language=skipped_no_language,
            skipped_filename_or_suffix=skipped_filename_or_suffix,
            skipped_empty_or_unreadable=skipped_empty_or_unreadable,
            skipped_too_large=skipped_too_large,
            chunks_to_embed=chunks_created,
        )

        # Hand off: embedding runs as a chain of small tasks
        embed_repo_batch.delay(repo_id, commit_sha)

        return {
            "status": "embedding",
            "repo_id": repo_id,
            "delta": is_delta,
            "chunks_to_embed": chunks_created,
            "diagnostics": {
                "files_walked": walked_total,
                "skipped_no_language": skipped_no_language,
                "skipped_filename_or_suffix": skipped_filename_or_suffix,
                "skipped_empty_or_unreadable": skipped_empty_or_unreadable,
                "skipped_too_large": skipped_too_large,
            },
        }

    except SoftTimeLimitExceeded:
        logger.error("ingestion_timed_out", repo_id=repo_id)
        mark_repo_failed(repo_id)
        raise
    except Exception as e:
        logger.error("ingestion_failed", error=str(e), repo_id=repo_id)
        mark_repo_failed(repo_id)
        raise
    finally:
        if tmp_dir and os.path.exists(tmp_dir):
            shutil.rmtree(tmp_dir, ignore_errors=True)
        if db:
            db.close()


# ── Task 2: embed one batch, then queue the next ───────────
@celery_app.task(bind=True, name="embed_repo_batch")
def embed_repo_batch(self, repo_id: str, commit_sha: str):
    """Embeds up to EMBED_TASK_BATCH chunks that have no embedding yet.
    Re-queues itself until none are left, then marks the repo completed.
    Safe to re-run: it only ever picks chunks without an embedding."""
    db = None
    try:
        db = get_db()
        cur = db.cursor()

        # Stop if the repo was deleted, or marked failed / re-queued meanwhile
        cur.execute("SELECT status FROM repos WHERE id = %s", (repo_id,))
        row = cur.fetchone()
        if row is None or row[0] != "embedding":
            logger.info("embedding_chain_stopped", repo_id=repo_id,
                        status=row[0] if row else None)
            return {"status": "stopped", "repo_id": repo_id}

        cur.execute(
            """SELECT c.id, c.content, c.file_id
               FROM chunks c
               JOIN files f ON f.id = c.file_id
               LEFT JOIN embeddings e ON e.chunk_id = c.id
               WHERE f.repo_id = %s AND e.chunk_id IS NULL
               ORDER BY c.file_id, c.start_line
               LIMIT %s""",
            (repo_id, EMBED_TASK_BATCH)
        )
        rows = cur.fetchall()

        if rows:
            vectors = embed_texts_via_web([r[1] for r in rows])
            execute_values(
                cur,
                """INSERT INTO embeddings (chunk_id, embedding, model_name)
                   VALUES %s ON CONFLICT DO NOTHING""",
                [
                    (str(r[0]), vec, EMBED_MODEL_NAME)
                    for r, vec in zip(rows, vectors)
                ]
            )
            # Heartbeat: keeps updated_at fresh so the stale check
            # never fails a repo that is still making progress.
            cur.execute(
                "UPDATE repos SET updated_at = now() WHERE id = %s",
                (repo_id,)
            )
            db.commit()

            write_cache_for_finished_files(cur, db, {str(r[2]) for r in rows})

            logger.info("embedded_batch", repo_id=repo_id, count=len(rows))
            embed_repo_batch.delay(repo_id, commit_sha)
            return {"status": "embedding", "repo_id": repo_id, "embedded": len(rows)}

        # Nothing left to embed — done
        cur.execute(
            "UPDATE files SET index_status = 'embedded' WHERE repo_id = %s",
            (repo_id,)
        )
        cur.execute(
            """UPDATE repos SET status = %s, last_indexed_commit = %s
               WHERE id = %s""",
            ("completed", commit_sha, repo_id)
        )
        db.commit()
        logger.info("ingestion_complete", repo_id=repo_id)
        return {"status": "completed", "repo_id": repo_id}

    except SoftTimeLimitExceeded:
        logger.error("embedding_timed_out", repo_id=repo_id)
        mark_repo_failed(repo_id)
        raise
    except Exception as e:
        logger.error("embedding_failed", error=str(e), repo_id=repo_id)
        mark_repo_failed(repo_id)
        raise
    finally:
        if db:
            db.close()

def decrypt_token(stored):
    if not stored or not TOKEN_ENCRYPTION_KEY:
        return None
    iv, ct, tag = (base64.b64decode(p) for p in stored.split(":"))
    return AESGCM(bytes.fromhex(TOKEN_ENCRYPTION_KEY)).decrypt(iv, ct + tag, None).decode()


def get_github_token(cur, repo_id):
    cur.execute(
        """SELECT u.github_token_enc FROM repos r
           JOIN users u ON u.id = r.user_id
           WHERE r.id = %s""",
        (repo_id,)
    )
    row = cur.fetchone()
    try:
        return decrypt_token(row[0]) if row else None
    except Exception as e:
        logger.warning("github_token_decrypt_failed", error=type(e).__name__)
        return None


def clone_repo(github_url, dest, token):
    """Clone with the user's token (needed for private repos). Falls back to an
    anonymous clone so public repos still work if the token was revoked.
    The error never includes the token, so it can't leak into logs."""
    no_prompt = {"GIT_TERMINAL_PROMPT": "0"}
    if token and github_url.startswith("https://github.com/"):
        authed = "https://x-access-token:" + token + "@" + github_url[len("https://"):]
        try:
            return git.Repo.clone_from(authed, dest, depth=1, single_branch=True, env=no_prompt)
        except git.GitCommandError:
            shutil.rmtree(dest, ignore_errors=True)
            os.makedirs(dest, exist_ok=True)
    try:
        return git.Repo.clone_from(github_url, dest, depth=1, single_branch=True, env=no_prompt)
    except git.GitCommandError as e:
        raise RuntimeError(
            "git clone failed (repo is private and no valid GitHub token, "
            f"or it does not exist): exit code {e.status}"
        ) from None