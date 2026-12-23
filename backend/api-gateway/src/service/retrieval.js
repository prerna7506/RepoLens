const axios = require('axios');
const pool = require('../db/db_connection');

const WORKER_URL = process.env.WORKER_URL || 'http://localhost:8000';

function reciprocalRankFusion(vectorResults, textResults, k = 60) {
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
}

// Returns the 10 best chunks for a question, best first.
async function retrieveChunks(question, repoId) {
    const embedRes = await axios.post(
        `${WORKER_URL}/embed`,
        { text: question },
        { timeout: 120000 }
    );
    const vectorStr = `[${embedRes.data.embedding.join(',')}]`;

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

    const textResults = await pool.query(
        `SELECT c.id as chunk_id, c.content, c.type, c.name,
                c.start_line, c.end_line, f.path
         FROM chunks c
         JOIN files f ON f.id = c.file_id
         WHERE f.repo_id = $1
           AND c.content_tsv @@ websearch_to_tsquery('english', $2)
         LIMIT 50`,
        [repoId, question]
    );

    return reciprocalRankFusion(vectorResults.rows, textResults.rows);
}

module.exports = { retrieveChunks };