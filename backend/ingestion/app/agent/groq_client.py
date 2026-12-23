import os
import requests

GROQ_URL = os.getenv("GROQ_BASE_URL", "https://api.groq.com/openai/v1")
MAX_WAIT_SECONDS = 120

class RetryLater(Exception):
    """A temporary problem: the same request may work after `seconds`."""

    def __init__(self, message: str, seconds: float):
        super().__init__(message)
        self.seconds = seconds

def count_tokens(text: str) -> int:
    """Cautious estimate (about 3 bytes per token). Real counts for code
    are usually lower, so requests stay inside Groq's limits."""
    return len((text or "").encode("utf-8", "ignore")) // 3 + 1

def trim_to_tokens(text: str, limit: int) -> str:
    """Keep whole lines from the start of `text` until the token limit."""
    if count_tokens(text) <= limit:
        return text
    kept, used = [], 0
    for line in text.split("\n"):
        used += count_tokens(line)
        if used > limit:
            break
        kept.append(line)
    return "\n".join(kept + ["... (trimmed)"])

def _wait_seconds(response, default: float) -> float:
    try:
        return float(response.headers["retry-after"]) + 1
    except (KeyError, ValueError):
        return default

def chat(**params) -> dict:
    """One Groq chat completion. Returns the first choice. Raises RetryLater
    for rate limits, server errors and malformed model output."""
    api_key = os.getenv("GROQ_API_KEY")
    if not api_key:
        raise RuntimeError("GROQ_API_KEY is not set for the ingestion worker")

    try:
        response = requests.post(
            f"{GROQ_URL}/chat/completions",
            headers={"Authorization": f"Bearer {api_key}"},
            json=params,
            timeout=90,
        )
    except (requests.ConnectionError, requests.Timeout) as err:
        raise RetryLater(f"Could not reach Groq ({type(err).__name__})", 10) from err

    if response.ok:
        data = response.json()
        return {**data["choices"][0], "tokens": (data.get("usage") or {}).get("total_tokens", 0)}

    try:
        error = response.json().get("error") or {}
    except (ValueError, AttributeError):
        error = {}
    message = f"Groq error {response.status_code}: {error.get('message', 'no details')}"

    if response.status_code == 429:
        wait = _wait_seconds(response, 30)
        if wait > MAX_WAIT_SECONDS:
            raise RuntimeError(
                f"Groq usage limit reached for {params['model']}. "
                f"Try again in about {int(wait // 60) + 1} minutes."
            )
        raise RetryLater(message, wait)
    if response.status_code >= 500:
        raise RetryLater(message, _wait_seconds(response, 10))
    if error.get("code") in ("tool_use_failed", "json_validate_failed"):
        raise RetryLater(message, 1)
    raise RuntimeError(message)