import json
import re

from tree_sitter import Language, Parser
import tree_sitter_bash
import tree_sitter_c
import tree_sitter_cpp
import tree_sitter_go
import tree_sitter_java
import tree_sitter_javascript
import tree_sitter_php
import tree_sitter_python
import tree_sitter_ruby
import tree_sitter_rust
import tree_sitter_typescript

MAX_CHUNK_LINES = 150

# ── Grammars ───────────────────────────────────────────────
_GRAMMARS = {
    "javascript": tree_sitter_javascript.language(),
    "typescript": tree_sitter_typescript.language_typescript(),
    "tsx": tree_sitter_typescript.language_tsx(),
    "python": tree_sitter_python.language(),
    "java": tree_sitter_java.language(),
    "go": tree_sitter_go.language(),
    "ruby": tree_sitter_ruby.language(),
    "php": tree_sitter_php.language_php(),
    "c": tree_sitter_c.language(),
    "cpp": tree_sitter_cpp.language(),
    "rust": tree_sitter_rust.language(),
    "shell": tree_sitter_bash.language(),
}
_PARSERS = {name: Parser(Language(ptr)) for name, ptr in _GRAMMARS.items()}

# ── Which syntax-tree nodes become which chunk type, per language ──
_JS = {
    "function": {"function_declaration", "generator_function_declaration"},
    "class": {"class_declaration"},
    "method": {"method_definition"},
    "import": {"import_statement"},
}
_TS = {
    **_JS,
    "class": {"class_declaration", "abstract_class_declaration",
              "interface_declaration", "enum_declaration"},
}
_C = {
    "function": {"function_definition"},
    "class": {"struct_specifier", "enum_specifier", "union_specifier"},
    "import": {"preproc_include"},
}
AST_SPECS = {
    "javascript": _JS,
    "typescript": _TS,
    "tsx": _TS,
    "python": {
        "function": {"function_definition"},
        "class": {"class_definition"},
        "import": {"import_statement", "import_from_statement"},
    },
    "java": {
        "class": {"class_declaration", "interface_declaration",
                  "enum_declaration", "record_declaration"},
        "method": {"method_declaration", "constructor_declaration"},
        "import": {"import_declaration"},
    },
    "go": {
        "function": {"function_declaration"},
        "method": {"method_declaration"},
        "class": {"type_declaration"},
        "import": {"import_declaration"},
    },
    "ruby": {
        "function": {"method", "singleton_method"},
        "class": {"class", "module"},
    },
    "php": {
        "function": {"function_definition"},
        "method": {"method_declaration"},
        "class": {"class_declaration", "interface_declaration",
                  "trait_declaration", "enum_declaration"},
        "import": {"namespace_use_declaration"},
    },
    "c": _C,
    "cpp": {**_C, "class": _C["class"] | {"class_specifier"}},
    "rust": {
        "function": {"function_item"},
        "class": {"struct_item", "enum_item", "trait_item", "impl_item"},
        "import": {"use_declaration"},
    },
    "shell": {"function": {"function_definition"}},
}
AST_SUPPORTED_LANGUAGES = set(AST_SPECS)

# Wrapper nodes whose range should be used instead of the inner
# definition, so decorators / annotations / `export` stay in the chunk.
_WRAPPERS = {"decorated_definition", "export_statement"}


# ── Generic line blocks (unchanged behaviour, reused everywhere) ──
def chunk_generic(code: str, max_lines: int = MAX_CHUNK_LINES, overlap: int = 20):
    lines = code.split("\n")
    if len(lines) <= max_lines:
        if not code.strip():
            return []
        return [{"type": "block", "name": "file", "content": code,
                 "start_line": 1, "end_line": len(lines), "parent_id": None}]
    chunks, step, i = [], max(max_lines - overlap, 1), 0
    while i < len(lines):
        end = min(i + max_lines, len(lines))
        content = "\n".join(lines[i:end])
        if content.strip():
            chunks.append({"type": "block", "name": f"lines_{i + 1}-{end}",
                           "content": content, "start_line": i + 1,
                           "end_line": end, "parent_id": None})
        if end == len(lines):
            break
        i += step
    return chunks


def _spans(lines, start, end, kind, name):
    """Turn a 1-based line range into one chunk, or several numbered
    parts if it is longer than MAX_CHUNK_LINES."""
    body = "\n".join(lines[start - 1:end])
    parts = chunk_generic(body)
    out = []
    for i, part in enumerate(parts, 1):
        out.append({
            "type": kind,
            "name": name if len(parts) == 1 else f"{name} (part {i})",
            "content": part["content"],
            "start_line": start + part["start_line"] - 1,
            "end_line": start + part["end_line"] - 1,
            "parent_id": None,
        })
    return out


# ── Syntax-tree chunking for every supported language ─────
def _node_name(node, src: bytes) -> str:
    n = node.child_by_field_name("name")
    if n is None:  # JS `res.json = function () {...}`
        n = node.child_by_field_name("left")
    if n is None:  # C / C++: the name sits inside nested declarators
        d = node.child_by_field_name("declarator")
        while d is not None and d.child_by_field_name("declarator") is not None:
            d = d.child_by_field_name("declarator")
        n = d
    if n is None:  # Rust `impl Foo`
        n = node.child_by_field_name("type")
    if n is None:  # Go `type Foo struct {}`
        for c in node.named_children:
            if c.type == "type_spec":
                n = c.child_by_field_name("name")
                break
    if n is None:
        return "anonymous"
    return src[n.start_byte:n.end_byte].decode("utf8", "ignore")


def _descendants(node):
    todo = [node]
    while todo:
        n = todo.pop()
        yield n
        todo.extend(n.children)


def parse_ast(code: str, language: str, top_level: bool = True):
    spec = AST_SPECS[language]
    kinds = {t: k for k, types in spec.items() for t in types}
    src = code.encode("utf8")
    tree = _PARSERS[language].parse(src)
    lines = code.split("\n")
    chunks = []
    import_lines = set()

    def kind_of(node):
        if not node.is_named:  # skip keyword tokens such as Ruby's `class`
            return None
        k = kinds.get(node.type)
        if k:
            # C/C++ `struct Foo x;` is a use, not a definition
            if k == "class" and language in ("c", "cpp") and node.child_by_field_name("body") is None:
                return None
            return k
        # JS/TS: const foo = () => {...} / function () {...}
        if node.type == "variable_declarator":
            v = node.child_by_field_name("value")
            if v is not None and v.type in ("arrow_function", "function_expression", "function"):
                return "function"
        # JS/TS: res.json = function json() {...}
        if node.type == "assignment_expression":
            v = node.child_by_field_name("right")
            if v is not None and v.type in ("arrow_function", "function_expression"):
                return "function"
        return None

    def outer(node):
        n = node
        while n.parent is not None and n.parent.type in _WRAPPERS | {
                "lexical_declaration", "variable_declaration", "expression_statement"}:
            n = n.parent
        return n

    def first_line(node):
        """Includes the comment right above, because it explains the code in words."""
        n = outer(node)
        line = n.start_point[0] + 1
        above = n.prev_named_sibling
        while above is not None and "comment" in above.type:
            gap = lines[above.end_point[0] + 1:line - 1]
            alone = not lines[above.start_point[0]][:above.start_point[1]].strip()
            if not alone or len(gap) > 1 or any(text.strip() for text in gap):
                break
            line = above.start_point[0] + 1
            above = above.prev_named_sibling
        return line

    def first_member_line(node):
        """Line where the class's first method starts, so the class chunk
        holds only its header/fields and methods are not stored twice."""
        best, todo = None, list(node.named_children)
        while todo:
            n = todo.pop()
            if kind_of(n) in ("function", "method"):
                line = first_line(n)
                best = line if best is None else min(best, line)
            else:
                todo.extend(n.named_children)
        return best

    def walk(node, owner=None):
        kind = kind_of(node)
        # Imports nested in a function, try block, etc. stay part of the
        # surrounding code instead of becoming separate chunks.
        if kind == "import" and node.parent != tree.root_node:
            kind = None
        child_owner = owner
        if kind:
            name = "import" if kind == "import" else _node_name(node, src)
            if node.type == "impl_item":  # Rust: keep `impl Foo` apart from `struct Foo`
                name = f"impl {name}"
            if node.type == "method_declaration" and language == "go":
                recv = node.child_by_field_name("receiver")
                types = [t for t in _descendants(recv) if t.type == "type_identifier"] if recv else []
                if types:
                    name = f"{src[types[0].start_byte:types[0].end_byte].decode()}.{name}"
            if kind == "function" and owner:
                kind = "method"
            if kind == "method" and owner:
                name = f"{owner}.{name}"
            span = outer(node)
            start, end = span.start_point[0] + 1, span.end_point[0] + 1
            if kind != "import":
                start = first_line(node)
            if span.end_point[1] == 0 and end > start:
                end -= 1  # node ends at the newline, not on the next line
            if kind == "class":
                member = first_member_line(node)
                if member and member > start:
                    end = member - 1
                child_owner = name.removeprefix("impl ")
            elif kind in ("function", "method"):
                child_owner = None  # nested helpers are not methods
            text = "\n".join(lines[start - 1:end])
            if kind == "import":
                import_lines.update(range(start, end + 1))
            elif kind == "class" or len(text.strip()) > 30:
                chunks.extend(_spans(lines, start, end, kind, name))
        for child in node.children:
            walk(child, child_owner)

    walk(tree.root_node)

    # One chunk per block of imports; blank lines do not break a block.
    block = []
    for ln in sorted(import_lines):
        if block and any(lines[i - 1].strip() for i in range(block[-1] + 1, ln)):
            chunks.extend(_spans(lines, block[0], block[-1], "import", "imports"))
            block = []
        block.append(ln)
    if block:
        chunks.extend(_spans(lines, block[0], block[-1], "import", "imports"))

    # Keep code that lives outside any function/class (Express route
    # registrations, script bodies, config objects) as "module" chunks.
    if top_level:
        covered = set()
        for c in chunks:
            covered.update(range(c["start_line"], c["end_line"] + 1))
        run = []

        def flush():
            if run and "\n".join(lines[run[0] - 1:run[-1]]).strip():
                body = "\n".join(lines[run[0] - 1:run[-1]])
                if len(body.strip()) > 30:
                    chunks.extend(_spans(lines, run[0], run[-1], "module", "top-level"))
            run.clear()

        for ln in range(1, len(lines) + 1):
            if ln in covered:
                flush()
            else:
                run.append(ln)
        flush()

    chunks.sort(key=lambda c: (c["start_line"], c["end_line"]))
    return chunks


# ── Markdown: one chunk per heading section ──────────────
def chunk_markdown(code: str):
    lines = code.split("\n")
    starts, in_fence = [], False
    for i, line in enumerate(lines):
        if line.lstrip().startswith("```"):
            in_fence = not in_fence
        elif not in_fence and re.match(r"#{1,6}\s+\S", line):
            starts.append(i)
    if not starts or starts[0] != 0:
        starts.insert(0, 0)
    chunks = []
    for a, b in zip(starts, starts[1:] + [len(lines)]):
        if not "\n".join(lines[a:b]).strip():
            continue
        title = lines[a].lstrip("#").strip() if lines[a].startswith("#") else "intro"
        chunks.extend(_spans(lines, a + 1, b, "section", title[:120]))
    return chunks


# ── Jupyter notebooks ────────────────────────────────────
def notebook_to_text(raw: str) -> str:
    """Convert .ipynb JSON to plain 'percent format' text. Outputs are
    dropped. The API gateway must use the identical conversion so line
    numbers in citations match what the code explorer shows."""
    nb = json.loads(raw)
    out = []
    for i, cell in enumerate(nb.get("cells", []), 1):
        src = cell.get("source", "")
        src = "".join(src) if isinstance(src, list) else (src or "")
        src = src.rstrip("\n")
        kind = cell.get("cell_type")
        if kind == "code":
            out.append(f"# %% [cell {i}]")
            out.append(src)
        elif kind == "markdown":
            out.append(f"# %% [markdown] [cell {i}]")
            out.extend("# " + line for line in src.split("\n"))
        else:
            continue
        out.append("")
    return "\n".join(out)


def chunk_notebook(text: str):
    """`text` is already the output of notebook_to_text()."""
    lines = text.split("\n")
    # Imports are already inside their cell's chunk.
    chunks = [c for c in parse_ast(text, "python", top_level=False) if c["type"] != "import"]
    covered = {ln for c in chunks for ln in range(c["start_line"], c["end_line"] + 1)}
    marks = [i for i, line in enumerate(lines) if line.startswith("# %% ")]
    for a, b in zip(marks, marks[1:] + [len(lines)]):
        header = lines[a]
        cell_no = header.rsplit("[cell ", 1)[1].rstrip("]")
        while b > a + 1 and not lines[b - 1].strip():
            b -= 1
        if "[markdown]" in header:
            first = next((l.lstrip("# ").strip() for l in lines[a + 1:b] if l.lstrip("# ").strip()), "")
            kind, name = "section", (first[:80] or f"cell {cell_no}")
        else:
            if not any(lines[i].strip() and i + 1 not in covered for i in range(a + 1, b)):
                continue
            kind, name = "cell", f"cell {cell_no}"
        chunks.extend(_spans(lines, a + 1, b, kind, name))
    chunks.sort(key=lambda c: (c["start_line"], c["end_line"]))
    return chunks


# ── Dispatcher ───────────────────────────────────────────
def parse_file(code: str, language: str):
    if language in AST_SUPPORTED_LANGUAGES:
        return parse_ast(code, language)
    if language == "markdown":
        return chunk_markdown(code)
    if language == "notebook":
        return chunk_notebook(code)
    return chunk_generic(code)