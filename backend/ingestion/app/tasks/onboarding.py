"""Runs the onboarding agent on the Celery queue, one model request per task,
so indexing jobs can run between steps on the single worker process."""
import json

from app.agent.onboarding_agent import advance, fail_overview, start_overview
from app.agent.onboarding_tools import query
from app.celery_app import celery_app
from app.logger import logger


@celery_app.task(name="start_overview")
def start_overview_task(repo_id: str, only_if_missing: bool = False):
    """`only_if_missing` is used after indexing: a repo that already has an
    overview keeps it until the user asks for an update."""
    if only_if_missing and query(
        "SELECT 1 FROM repo_overviews WHERE repo_id = %s AND content IS NOT NULL LIMIT 1",
        (repo_id,),
    ):
        return {"status": "skipped", "reason": "This repo already has an overview"}

    state, reason = start_overview(repo_id)
    if state is None:
        logger.info("onboarding_skipped", repo_id=repo_id, reason=reason)
        return {"status": "skipped", "reason": reason}
    _save_progress(state)
    overview_step.delay(state)
    return {"status": "started", "overview_id": state["overview_id"]}


@celery_app.task(name="overview_step")
def overview_step(state: dict):
    rows = query(
        """SELECT o.status,
                  (r.status = 'completed' AND r.last_indexed_commit = o.commit_sha) AS repo_unchanged
           FROM repo_overviews o JOIN repos r ON r.id = o.repo_id
           WHERE o.id = %s""",
        (state["overview_id"],),
    )
    if not rows or rows[0]["status"] != "running":
        return {"status": "stopped"} 
    if not rows[0]["repo_unchanged"]:
        fail_overview(state, RuntimeError("The repository was re-indexed while the overview was being written"))
        return {"status": "failed"}

    try:
        wait = advance(state)
    except Exception as err:
        fail_overview(state, err)
        return {"status": "failed"}

    if state["phase"] == "done":
        return {"status": "completed"}
    _save_progress(state)
    # The worker is free for other jobs during the wait.
    overview_step.apply_async(args=[state], countdown=wait)
    return {"status": "running"}


def _save_progress(state: dict):
    query(
        "UPDATE repo_overviews SET progress = %s WHERE id = %s",
        (json.dumps({"phase": state["phase"], "findings": len(state["notes"])}), state["overview_id"]),
    )