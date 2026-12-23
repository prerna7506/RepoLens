function checkCitations(citations, chunks) {
  return citations.map((c) => {
    const ranges = chunks
      .filter((chunk) => chunk.path === c.file)
      .sort((a, b) => a.start_line - b.start_line);

    let next = c.startLine; // first cited line not found yet
    for (const r of ranges) {
      if (r.start_line <= next && r.end_line >= next) next = r.end_line + 1;
    }
    return { ...c, verified: c.startLine <= c.endLine && next > c.endLine };
  });
}

module.exports = { checkCitations };