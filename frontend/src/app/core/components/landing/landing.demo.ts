export interface Citation {
  label: string;
  from: number;
  to: number;
}

export interface Example {
  question: string;
  file: string;
  firstLine: number;
  code: string;
  answer: string;
  citations: Citation[];
}

export interface Claim {
  text: string;
  supported: boolean;
  reason: string;
  from: number;
  to: number;
}

export const EXAMPLES: Example[] = [
  {
    question: 'How does the API check that a user is signed in?',
    file: 'src/middleware/auth.js',
    firstLine: 3,
    code: `function requireAuth(req, res, next) {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'Missing access token' });
  }

  const token = header.split(' ')[1];
  try {
    const payload = verifyAccessToken(token);
    req.user = { id: payload.sub, username: payload.username };
    next();
  } catch (err) {
    return res.status(401).json({ error: 'Invalid or expired access token' });
  }
}`,
    answer:
      'requireAuth reads the Bearer token, verifies it and attaches the user to the request. A missing or expired token gets a 401.',
    citations: [
      { label: 'Lines 11–13', from: 11, to: 13 },
      { label: 'Lines 5–6', from: 5, to: 6 },
    ],
  },
  {
    question: 'How are search results ranked?',
    file: 'src/services/retrieval.js',
    firstLine: 6,
    code: `function reciprocalRankFusion(vectorResults, textResults, k = 60) {
    const scores = {};
    const lookup = {};

    for (const results of [vectorResults, textResults]) {
        results.forEach((r, i) => {
            scores[r.chunk_id] = (scores[r.chunk_id] || 0) + 1 / (k + i + 1);
            lookup[r.chunk_id] = lookup[r.chunk_id] || r;
        });
    }

    return Object.entries(scores)
        .sort((a, b) => b[1] - a[1])
        .slice(0, 10)
        .map(([id]) => lookup[id]);
}`,
    answer:
      'Each chunk scores points for its place in the meaning search and the keyword search, so code found by both rises. The best 10 are kept.',
    citations: [
      { label: 'Lines 10–15', from: 10, to: 15 },
      { label: 'Lines 17–20', from: 17, to: 20 },
    ],
  },
  {
    question: 'How are the AI’s citations checked?',
    file: 'src/utils/citations.js',
    firstLine: 1,
    code: `function checkCitations(citations, chunks) {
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
}`,
    answer:
      'checkCitations walks through the code the AI was shown from the cited file. If any cited line was not in it, the citation is not verified.',
    citations: [
      { label: 'Lines 7–10', from: 7, to: 10 },
      { label: 'Line 11', from: 11, to: 11 },
    ],
  },
];

// Claims about the first example, for the "check it yourself" section.
export const CLAIMS: Claim[] = [
  {
    text: 'A request without a Bearer token gets a 401.',
    supported: true,
    reason: 'Lines 5–6 return a 401 when the header is missing or has another format.',
    from: 5,
    to: 6,
  },
  {
    text: 'Expired tokens are refreshed automatically.',
    supported: false,
    reason: 'Line 15 returns a 401 for an expired token. Nothing here refreshes it.',
    from: 14,
    to: 15,
  },
  {
    text: 'The username is added to the request.',
    supported: true,
    reason: 'Line 12 puts the id and username on req.user.',
    from: 12,
    to: 12,
  },
];

export const TOUR = [
  { file: 'src/index.js', title: 'Where the server starts', text: 'Read this first to see which routes and services the app loads.' },
  { file: 'src/routes/query.js', title: 'Where questions arrive', text: 'Shows the checks a question passes before any code is searched.' },
  { file: 'src/services/retrieval.js', title: 'How code is found', text: 'Runs the meaning search and the keyword search, then merges them.' },
  { file: 'src/services/llm.js', title: 'How answers are written', text: 'Sends the best matches to the AI model and reads back its answer.' },
];

export interface Token {
  text: string;
  kind: string;
}

const PATTERN =
  /(?<comment>\/\/.*)|(?<string>'[^']*')|(?<keyword>\b(?:function|const|let|return|if|for|of|try|catch)\b)|(?<call>\w+(?=\())/g;

/** Splits one line of code into coloured pieces. */
export function highlight(line: string): Token[] {
  const tokens: Token[] = [];
  let end = 0;
  for (const match of line.matchAll(PATTERN)) {
    if (match.index > end) tokens.push({ text: line.slice(end, match.index), kind: '' });
    const kind = Object.entries(match.groups!).find(([, value]) => value)![0];
    tokens.push({ text: match[0], kind });
    end = match.index + match[0].length;
  }
  if (end < line.length) tokens.push({ text: line.slice(end), kind: '' });
  return tokens;
}

export function toLines(example: Example) {
  return example.code
    .split('\n')
    .map((line, i) => ({ number: example.firstLine + i, tokens: highlight(line) }));
}
