import json

from app.chunker import MAX_CHUNK_LINES, notebook_to_text, parse_file

PYTHON = """import os

class Shop:
    name = "demo"

    def add(self, a, b):
        total = a + b
        return total

def hello(person):
    message = "Hello " + person
    return message
"""


def test_functions_and_methods_become_chunks():
    names = {c["name"]: c["type"] for c in parse_file(PYTHON, "python")}
    assert names["Shop.add"] == "method"
    assert names["hello"] == "function"


def test_javascript_functions_assigned_to_a_property():
    code = "/**\n * Send a JSON response.\n */\n\nres.json = function json(obj) {\n  const body = JSON.stringify(obj);\n  return this.send(body);\n};\n"
    chunk = next(c for c in parse_file(code, "javascript") if c["type"] == "function")
    assert chunk["name"] == "res.json"
    assert chunk["start_line"] == 1  # the comment above explains it, so it is included


def test_line_numbers_point_at_the_code():
    lines = PYTHON.split("\n")
    for chunk in parse_file(PYTHON, "python"):
        assert chunk["content"] == "\n".join(lines[chunk["start_line"] - 1:chunk["end_line"]])


def test_long_functions_are_split_without_losing_lines():
    code = "def long(a):\n" + "\n".join(f"    a = a + {i}" for i in range(400))
    chunks = parse_file(code, "python")
    covered = {n for c in chunks for n in range(c["start_line"], c["end_line"] + 1)}
    assert len(chunks) > 1
    assert covered == set(range(1, 402))
    assert all(c["end_line"] - c["start_line"] < MAX_CHUNK_LINES for c in chunks)


def test_markdown_is_split_by_heading():
    chunks = parse_file("# One\ntext\n\n## Two\nmore", "markdown")
    assert [c["name"] for c in chunks] == ["One", "Two"]


def test_notebook_outputs_are_dropped():
    notebook = {"cells": [{"cell_type": "code", "source": ["print(1)"], "outputs": [{"text": "SECRET"}]}]}
    text = notebook_to_text(json.dumps(notebook))
    assert "print(1)" in text and "SECRET" not in text
