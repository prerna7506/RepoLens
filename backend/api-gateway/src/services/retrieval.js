const axios = require('axios');
const pool = require('../db/db_connection');
const { logger } = require('../utils/logger');

const WORKER_URL = process.env.WORKER_URL || 'http://localhost:8000';

const TEST_FILE = /(^|\/)(tests?|__tests__|test-files)\/|(^|\/)test_[^/]*$|[._]test\.[a-z]+$/i;

// Tests repeat the words of the code they check, so they would push it out of the results.
function weightFor(question) {
    const wantsTests = /\btest/i.test(question);
    return (chunk) => (!wantsTests && TEST_FILE.test(chunk.path) ? 0.5 : 1);
}

function reciprocalRankFusion(vectorResults, textResults, weight = () => 1, k = 60) {
    const scores = {};
    const lookup = {};

    for (const results of [vectorResults, textResults]) {
        results.forEach((r, i) => {
            scores[r.chunk_id] = (scores[r.chunk_id] || 0) + weight(r) / (k + i + 1);
            lookup[r.chunk_id] = lookup[r.chunk_id] || r;
        });
    }

    return Object.entries(scores)
        .sort((a, b) => b[1] - a[1])
        .slice(0, 10)
        .map(([id]) => lookup[id]);
}

// The worker can be asleep or restarting, so keep trying for a while.
async function embedQuestion(question) {
    const giveUpAt = Date.now() + 90000;
    for (let wait = 2000; ; wait = Math.min(wait * 2, 15000)) {
        try {
            const { data } = await axios.post(
                `${WORKER_URL}/embed`,
                { text: question },
                { timeout: giveUpAt - Date.now() }
            );
            return data.embedding;
        } catch (err) {
            const status = err.response?.status;
            logger.warn('worker_embed_failed', { status, code: err.code, error: err.message });
            const temporary = status ? [502, 503, 504].includes(status) : err.code !== 'ECONNREFUSED';
            if (!temporary || Date.now() + wait >= giveUpAt) {
                throw Object.assign(
                    new Error('Code search is not available right now. Please try again in a minute.'),
                    { status: 503 }
                );
            }
            await new Promise((resolve) => setTimeout(resolve, wait));
        }
    }
}

// Turns "loginUser src/auth.js" into words that a question can match: "login User src auth js"
const NAME_WORDS = `to_tsvector('english', regexp_replace(
    coalesce(c.name, '') || ' ' || regexp_replace(f.path, '[/._-]+', ' ', 'g'),
    '([a-z0-9])([A-Z])', '\\1 \\2', 'g'))`;

// Finds chunks with ANY word of the question, best match first.
// Words in the function or file name count more than words in the code.
const KEYWORD_SEARCH = `
    WITH q AS (
        SELECT replace(plainto_tsquery('english', $2)::text, ' & ', ' | ')::tsquery AS words
    )
    SELECT c.id as chunk_id, c.content, c.type, c.name,
           c.start_line, c.end_line, f.path
    FROM q
    CROSS JOIN chunks c
    JOIN files f ON f.id = c.file_id
    WHERE f.repo_id = $1
      AND (c.content_tsv || ${NAME_WORDS}) @@ q.words
    ORDER BY ts_rank(setweight(${NAME_WORDS}, 'A') || c.content_tsv, q.words) DESC, c.id
    LIMIT 50`;

// Returns the 10 best chunks for a question, best first.
async function retrieveChunks(question, repoId) {
    const embedding = await embedQuestion(question);
    const vectorStr = `[${embedding.join(',')}]`;

    const vectorResults = await pool.query(
        `SELECT c.id as chunk_id, c.content, c.type, c.name,
                c.start_line, c.end_line, f.path,
                e.embedding <=> $1 AS distance
         FROM embeddings e
         JOIN chunks c ON c.id = e.chunk_id
         JOIN files f ON f.id = c.file_id
         WHERE f.repo_id = $2
         ORDER BY distance ASC
         LIMIT 50`,
        [vectorStr, repoId]
    );

    const textResults = await pool.query(KEYWORD_SEARCH, [repoId, question]);

    return reciprocalRankFusion(vectorResults.rows, textResults.rows, weightFor(question));
}

module.exports = { retrieveChunks, reciprocalRankFusion, weightFor };