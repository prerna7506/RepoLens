import os
import re
from collections import Counter
from difflib import SequenceMatcher
import psycopg2
import requests
from psycopg2.extras import RealDictCursor

from app.agent.groq_client import trim_to_tokens
from app.config import DATABASE_URL
from app.logger import logger

EMBED_SERVICE_URL = os.getenv(
    "EMBED_SERVICE_URL", f"http://127.0.0.1:{os.getenv('PORT', '8000')}"
)

MAX_READ_LINES = 120
MAX_RESULT_TOKENS = 1100
MAX_NOTES = 30
NOTE_TOPICS = ["purpose", "tech_stack", "architecture", "entry_point", "flow", "setup"]
# finish() asks once for any of these that has no note yet.
EXPECTED_TOPICS = ["purpose", "tech_stack", "entry_point", "flow"]
MAX_SNAP_LINES = 200

def query(sql: str, params=()) -> list:
    """Run one statement on its own connection, so no connection sits idle
    while the agent waits for the model."""
    db = psycopg2.connect(DATABASE_URL)
    try:
        with db, db.cursor(cursor_factory=RealDictCursor) as cur:
            cur.execute(sql, params)
            return [dict(row) for row in cur.fetchall()] if cur.description else []
    finally:
        db.close()

# ── Tool definitions sent to the model ───────────────────
def _tool(name, description, properties, required=None):
    return {
        "type": "function",
        "function": {
            "name": name,
            "description": description,
            "parameters": {
                "type": "object",
                "properties": properties,
                "required": list(properties) if required is None else required,
            },
        },
    }

_STR = {"type": "string"}
_INT = {"type": "integer"}

TOOL_DEFINITIONS = [
    _tool("list_tree", "List the files and folders directly inside a folder.", {
        "path": {"type": "string", "description": 'Folder path, or "" for the repo root'},
    }),
    _tool("read_file", f"Read up to {MAX_READ_LINES} lines of a file.",
          {"path": _STR, "start_line": _INT, "end_line": _INT}, ["path"]),
    _tool("search_code", "Search the code by meaning and by keyword.", {"query": _STR}),
    _tool("find_symbol", "Find where a function, class or method is defined.", {
        "name": {"type": "string", "description": 'For example "login" or "AuthService.login"'},
    }),
    _tool("save_notes",
          "Save facts you have confirmed in code you have seen. "
          "Only saved notes reach the final overview.",
          {"notes": {
              "type": "array",
              "items": {
                  "type": "object",
                  "properties": {
                      "topic": {"type": "string", "enum": NOTE_TOPICS},
                      "finding": {"type": "string", "description": "One or two sentences"},
                      "path": _STR, "start_line": _INT, "end_line": _INT,
                  },
                  "required": ["topic", "finding", "path", "start_line", "end_line"],
              },
          }}),
    _tool("finish", "Call this when the notes cover purpose, architecture, "
                    "entry points and the main flows.", {}),
]

# ── Helpers ──────────────────────────────────────────────
def _clean_path(path) -> str:
    path = str(path or "").strip()
    while path.startswith(("./", "/")):
        path = path[2:] if path.startswith("./") else path[1:]
    path = path.rstrip("/")
    return "" if path == "." else path

def _escape_like(text: str) -> str:
    return text.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")

def _to_int(value, default: int) -> int:
    try:
        return int(value)
    except (TypeError, ValueError, OverflowError):
        return default

class OnboardingTools:
    """Read-only tools locked to one repo. `notes` and `seen` live in the
    run's state dict, so a run can be saved as JSON and resumed."""

    def __init__(self, repo_id: str, state: dict):
        self.repo_id = repo_id
        self.state = state
        self.notes = state.setdefault("notes", [])
        self.seen = state.setdefault("seen", {})  # path -> line numbers shown

    def run(self, name: str, args: dict) -> str:
        handlers = {
            "list_tree": lambda: self.list_tree(args.get("path")),
            "read_file": lambda: self.read_file(
                args.get("path"), args.get("start_line"), args.get("end_line")),
            "search_code": lambda: self.search_code(args.get("query")),
            "find_symbol": lambda: self.find_symbol(args.get("name")),
            "save_notes": lambda: self.save_notes(args.get("notes")),
            "finish": self.finish,
        }
        if name not in handlers:
            return f'Unknown tool "{name}".'
        return handlers[name]()

    def render(self, path: str, numbered: list, limit: int = MAX_RESULT_TOKENS) -> str:
        """Numbered lines within the token limit. Records exactly which
        lines the model was shown."""
        text = "\n".join(f"{n}: {line[:300]}" for n, line in numbered)
        shown = trim_to_tokens(text, limit)
        count = len(numbered) if shown == text else shown.count("\n")
        lines = set(self.seen.get(path, [])) | {n for n, _ in numbered[:count]}
        if lines:
            self.seen[path] = sorted(lines)
        return shown

    # ── Exploring ────────────────────────────────────────
    def list_tree(self, path) -> str:
        folder = _clean_path(path)
        prefix = f"{folder}/" if folder else ""
        rows = query(
            "SELECT path, language FROM files "
            "WHERE repo_id = %s AND starts_with(path, %s) ORDER BY path",
            (self.repo_id, prefix),
        )
        if not rows:
            return f'No folder "{folder}".'
        folders, files = Counter(), []
        for row in rows:
            name, slash, _ = row["path"][len(prefix):].partition("/")
            if slash:
                folders[name] += 1
            else:
                files.append(f"{name} ({row['language']})")
        lines = [f"{name}/ ({count} files)" for name, count in folders.items()]
        return trim_to_tokens("\n".join(lines + files), MAX_RESULT_TOKENS)

    def load_lines(self, path: str, start: int, end: int) -> list:
        """Rebuild a file from its chunks, so line numbers always match the
        index, including converted notebooks. No GitHub request is needed."""
        rows = query(
            """SELECT c.content, c.start_line
               FROM chunks c JOIN files f ON f.id = c.file_id
               WHERE f.repo_id = %s AND f.path = %s
                 AND c.start_line <= %s AND c.end_line >= %s
               ORDER BY c.start_line""",
            (self.repo_id, path, end, start),
        )
        lines = {}
        for row in rows:
            for n, line in enumerate(row["content"].split("\n"), row["start_line"]):
                if start <= n <= end:
                    lines.setdefault(n, line)
        return sorted(lines.items())

    def read_file(self, path, start_line=None, end_line=None) -> str:
        path = _clean_path(path)
        rows = query(
            """SELECT max(c.end_line) AS last_line
               FROM files f LEFT JOIN chunks c ON c.file_id = f.id
               WHERE f.repo_id = %s AND f.path = %s
               GROUP BY f.id""",
            (self.repo_id, path),
        )
        if not rows:
            return self._suggest_paths(path)
        last = rows[0]["last_line"]
        if not last:
            return f'"{path}" has no indexed content.'
        start = max(1, _to_int(start_line, 1))
        if start > last:
            return f'"{path}" only has {last} lines.'
        end = min(last, start + MAX_READ_LINES - 1, max(start, _to_int(end_line, last)))
        lines = self.load_lines(path, start, end)
        if not lines:
            return f"No indexed content in lines {start}-{end}."
        return f"{path} ({last} lines in total)\n{self.render(path, lines)}"

    def _suggest_paths(self, path: str) -> str:
        name = path.split("/")[-1]
        rows = query(
            "SELECT path FROM files WHERE repo_id = %s AND path ILIKE %s "
            "ORDER BY length(path) LIMIT 5",
            (self.repo_id, f"%{_escape_like(name)}%"),
        ) if name else []
        hint = f" Similar files: {', '.join(r['path'] for r in rows)}" if rows else ""
        return f'No file "{path}".{hint}'

    def find_symbol(self, name) -> str:
        symbol = str(name or "").strip()
        if not symbol:
            return "Give a symbol name."
        like = _escape_like(symbol)
        rows = query(
            """SELECT f.path, c.type, c.name, c.start_line, c.end_line
               FROM chunks c JOIN files f ON f.id = c.file_id
               WHERE f.repo_id = %s
                 AND c.type IN ('function', 'class', 'method')
                 AND c.name ILIKE %s
               ORDER BY (lower(c.name) = lower(%s)) DESC, (c.name ILIKE %s) DESC,
                        length(c.name), f.path
               LIMIT 10""",
            (self.repo_id, f"%{like}%", symbol, f"%.{like}"),
        )
        if not rows:
            return f'No function, class or method named like "{symbol}". Try search_code.'
        return "\n".join(
            f"{r['type']} {r['name']} - {r['path']}:{r['start_line']}-{r['end_line']}"
            for r in rows
        )

    def search_code(self, text) -> str:
        text = str(text or "").strip()
        if not text:
            return "Give a search query."
        rows = hybrid_search(self.repo_id, text, limit=5)
        if not rows:
            return "No matches."
        results = []
        for r in rows:
            lines = list(enumerate(r["content"].split("\n")[:14], r["start_line"]))
            results.append(
                f"{r['path']}:{r['start_line']}-{r['end_line']} ({r['type']} {r['name']})\n"
                + self.render(r["path"], lines, 200)
            )
        return "\n---\n".join(results)

    # ── Notes ────────────────────────────────────────────
    def save_notes(self, notes) -> str:
        if not isinstance(notes, list) or not notes:
            return 'Send a "notes" array with at least one note.'
        return "\n".join(
            self._save_note(note) if isinstance(note, dict) else "Rejected: not a note object."
            for note in notes
        )

    def _save_note(self, note: dict) -> str:
        """Accepted only for lines the model has actually been shown."""
        if len(self.notes) >= MAX_NOTES:
            return "Note limit reached. Call finish."
        path = _clean_path(note.get("path"))
        finding = str(note.get("finding") or "").strip()[:400]
        if not finding:
            return "Rejected: the finding is empty."
        if path not in self.seen:
            return f'Rejected: you have not read "{path}" yet.'
        start = _to_int(note.get("start_line"), 0)
        end = max(start, _to_int(note.get("end_line"), start))
        lines = [n for n in self.seen[path] if start <= n <= end]
        if not lines:
            return f'Rejected: you have not seen lines {start}-{end} of "{path}".'
        start, end = self._align(path, finding, start, end)
        lines = [n for n in self.seen[path] if start <= n <= end] or lines
        duplicate = self._find_duplicate(path, finding, lines[0], lines[-1])
        if duplicate:
            return f"Already saved as note {duplicate}. Look at something new."
        topic = note.get("topic")
        self.notes.append({
            "id": len(self.notes) + 1,
            "topic": topic if topic in NOTE_TOPICS else "architecture",
            "finding": finding,
            "file": path,
            "startLine": lines[0],
            "endLine": lines[-1],
        })
        return f"Saved as note {len(self.notes)}."

    def _align(self, path: str, finding: str, start: int, end: int):
        """The model's line ranges can drift. If the finding names a function
        or class that the range only partly covers, use its exact lines."""
        extents = {}
        for row in query(
            """SELECT c.name, c.start_line, c.end_line
               FROM chunks c JOIN files f ON f.id = c.file_id
               WHERE f.repo_id = %s AND f.path = %s
                 AND c.type IN ('function', 'class', 'method')""",
            (self.repo_id, path),
        ):
            name = re.sub(r" \(part \d+\)$", "", row["name"] or "")
            # A method also extends its class, whose own chunk is only the header.
            for key in {name, name.rpartition(".")[0]} - {""}:
                low, high = extents.get(key, (row["start_line"], row["end_line"]))
                extents[key] = (min(low, row["start_line"]), max(high, row["end_line"]))

        named = [
            (low, high) for name, (low, high) in extents.items()
            if low <= end and high >= start
            and re.search(rf"(?<!\w){re.escape(name.split('.')[-1])}(?!\w)", finding)
        ]
        if not named:
            return start, end
        low, high = min(n[0] for n in named), max(n[1] for n in named)
        inside = low <= start and end <= high
        return (start, end) if inside or high - low >= MAX_SNAP_LINES else (low, high)

    def _find_duplicate(self, path: str, finding: str, start: int, end: int):
        for note in self.notes:
            if note["file"] != path:
                continue
            shared = min(end, note["endLine"]) - max(start, note["startLine"]) + 1
            total = max(end, note["endLine"]) - min(start, note["startLine"]) + 1
            alike = SequenceMatcher(None, finding.lower(), note["finding"].lower()).ratio()
            if shared / total >= 0.8 and alike >= 0.6:
                return note["id"]
        return None

    def finish(self) -> str:
        if not self.notes:
            return "Save some notes before finishing."
        covered = {n["topic"] for n in self.notes}
        missing = [t for t in EXPECTED_TOPICS if t not in covered]
        if missing and not self.state.get("asked_for_missing"):
            self.state["asked_for_missing"] = True
            return (f"No notes yet for: {', '.join(missing)}. Look for these and save notes, "
                    "or call finish again if the repo does not have them.")
        self.state["finished"] = True
        return "Done."


# ── Search: vector + keyword, merged by rank ─────────────
_CHUNK_COLUMNS = "c.id, c.content, c.type, c.name, c.start_line, c.end_line, f.path"

def _vector_search(repo_id: str, text: str) -> list:
    response = requests.post(f"{EMBED_SERVICE_URL}/embed", json={"text": text}, timeout=60)
    response.raise_for_status()
    vector = "[" + ",".join(map(str, response.json()["embedding"])) + "]"
    return query(
        f"""SELECT {_CHUNK_COLUMNS}
            FROM embeddings e
            JOIN chunks c ON c.id = e.chunk_id
            JOIN files f ON f.id = c.file_id
            WHERE f.repo_id = %s
            ORDER BY e.embedding <=> %s::vector
            LIMIT 20""",
        (repo_id, vector),
    )

def _keyword_search(repo_id: str, text: str) -> list:
    return query(
        f"""SELECT {_CHUNK_COLUMNS}
            FROM chunks c
            JOIN files f ON f.id = c.file_id,
                 websearch_to_tsquery('english', %s) q
            WHERE f.repo_id = %s AND c.content_tsv @@ q
            ORDER BY ts_rank(c.content_tsv, q) DESC
            LIMIT 20""",
        (text, repo_id),
    )

def hybrid_search(repo_id: str, text: str, limit: int) -> list:
    try:
        by_meaning = _vector_search(repo_id, text)
    except (requests.RequestException, psycopg2.Error, KeyError, ValueError) as err:
        logger.warning("onboarding_vector_search_failed", error=str(err))
        by_meaning = []  # keyword search still works on its own

    scores, found = Counter(), {}
    for rows in (by_meaning, _keyword_search(repo_id, text)):
        for rank, row in enumerate(rows):
            scores[row["id"]] += 1 / (61 + rank)
            found[row["id"]] = row
    return [found[chunk_id] for chunk_id, _ in scores.most_common(limit)]