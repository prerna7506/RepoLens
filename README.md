# RepoLens

![Tests](https://github.com/prerna7506/RepoLens/actions/workflows/tests.yml/badge.svg)

**Ask questions about any GitHub repository in plain English, and get answers that link to the exact lines of code.**

RepoLens clones a repository, splits it into functions and classes, and indexes it for search. When you ask a question, it finds the most relevant code, sends only that code to an AI model, and checks that every citation points to code the model was really shown.

## Features

**Understand a codebase**
- **Chat with a repository**: answers appear as they are written, with clickable file and line references
- **Follow-up questions**: ask "explain that more" and RepoLens uses your last three questions to understand what you mean
- **Automatic overview**: an AI agent explores each new repository and writes a cited summary, tech stack, architecture, main flows and a guided tour of the files to read first
- **Code explorer**: browse the file tree with syntax highlighting, including Jupyter notebooks
- **Public repositories, and private ones if you allow it**, using your GitHub sign-in

**Trust the answers**
- **Citation check**: references to code the AI was never shown are marked "not verified"
- **Verify answer**: a second AI model checks each claim against the code and labels it supported, partly supported or unsupported

**Stay up to date, and in control**
- **Update notifications**: see new commits and changed files, then re-index when you choose
- **Size check**: very large repositories are refused before indexing starts, with a clear message
- **Usage page**: today's AI tokens, the last 7 days and your limits
- **Search history**, light and dark themes, and notification settings

## How it works

<img width="834" height="425" alt="image" src="https://github.com/user-attachments/assets/ef5c2013-29fc-499c-81f7-9b161f7d5fbd" />

1. **Check.** The API asks GitHub for the file list and refuses repositories that are too large.
2. **Index.** The worker clones the repository and splits it into chunks. Tree-sitter finds functions, classes and methods in JavaScript, TypeScript, Python, Java, Go, Ruby, PHP, C, C++, Rust and Bash. Markdown is split by section and notebooks by cell. Other supported files, such as HTML, CSS, JSON, YAML, SQL and Vue, are split into blocks of lines.
3. **Embed.** Each chunk is embedded on the worker with `BAAI/bge-small-en-v1.5`. Results are cached in Redis, so unchanged files are not embedded again.
4. **Search.** A follow-up is first rewritten by a small AI model so it makes sense on its own. The question then runs two searches: by meaning (pgvector) and by keyword (Postgres full-text search, where matches in function and file names count more). Reciprocal Rank Fusion merges the results. Test files rank lower unless the question is about tests.
5. **Answer.** The best chunks, up to about 3,000 tokens, go to `openai/gpt-oss-120b` on Groq. The answer is streamed to the page as it is written, followed by its citations.
6. **Verify.** Every citation is compared with the code that was sent. **Verify answer** then checks the claims themselves, when you ask for it.

Lockfiles, minified files, symbolic links, common JavaScript and TypeScript test files, and files over about 2 MB are skipped.

## Search quality

Measured on 36 questions about RepoLens, Express and Flask that were not used for tuning. "Before" is the first version of the hybrid search.

| | Before | After |
|---|---|---|
| Right code is the first result | 22% | 47% |
| Right code is in the top 5 | 67% | 75% |
| Right code is in the top 10 | 75% | 83% |

Three changes made the difference: keyword search now matches any word of the question and ranks the results, test files no longer push out the real code, and functions written as `res.json = function () {}` are recognised.

With 36 questions, small differences can be chance. The first result improved the most.

To run it, add the three repositories in RepoLens, keep the worker running, and then:

```bash
cd backend/api-gateway
node evaluation/run.js
```

The questions are in `evaluation/questions.jsonl`. Use `questions-tuning.jsonl` when you change the search, so the first file stays a fair test.

## Tech stack

| Part | Technology |
|---|---|
| Frontend | Angular 21, TypeScript, Socket.io client |
| API gateway | Node.js, Express 5, Socket.io, JWT |
| Worker | Python 3.11, FastAPI, Celery, Tree-sitter, fastembed |
| Database | PostgreSQL with pgvector and full-text search |
| Queue, cache and rate limits | Redis |
| AI models (Groq) | `openai/gpt-oss-120b` and `openai/gpt-oss-20b` |
| Tests | Node.js test runner, pytest, GitHub Actions |
| Hosting | Vercel (frontend), Render (backend) |

## Getting started

### You need

- Node.js 22 and Python 3.11
- A hosted PostgreSQL database with pgvector, such as Supabase. The API gateway always connects over TLS, so a plain local Postgres won't work without changing `db_connection.js`.
- Redis, local or hosted (such as Upstash)
- A [GitHub OAuth app](https://github.com/settings/developers) with the callback URL `http://localhost:3000/auth/github/callback`
- A [Groq API key](https://console.groq.com)

### 1. Get the code

```bash
git clone https://github.com/prerna7506/RepoLens.git
cd RepoLens
cp .env.example .env
```

### 2. Fill in `.env`

Both backend services read this one file from the repository root.

| Variable | What it is |
|---|---|
| `DATABASE_URL` | PostgreSQL connection string |
| `REDIS_URL` | `redis://...`, or `rediss://...` for TLS |
| `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET` | Two different random strings: run `openssl rand -hex 32` twice |
| `TOKEN_ENCRYPTION_KEY` | Encrypts saved GitHub tokens. Must be 64 hex characters: `openssl rand -hex 32` |
| `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET` | From your GitHub OAuth app |
| `GITHUB_CALLBACK_URL` | `http://localhost:3000/auth/github/callback` |
| `GROQ_API_KEY` | From Groq |
| `FRONTEND_URL` | `http://localhost:4200` |
| `WORKER_URL` | `http://localhost:8000` |

Optional:

| Variable | Default | What it does |
|---|---|---|
| `DAILY_TOKEN_LIMIT` | `50000` | AI tokens each user can spend per day on questions and answer checks |
| `UPDATE_CHECK_MINUTES` | `15` | How often each repository is checked for new commits |
| `MAX_CODE_FILES` | `3000` | Most code files a repository can have |
| `MAX_REPO_MB` | `300` | Largest total file size of a repository, in MB |
| `VERIFY_MODEL` | `openai/gpt-oss-20b` | Model behind **Verify answer** |
| `GITHUB_WEBHOOK_SECRET` | none | Needed only for webhooks. Without it, all webhooks are refused |

Don't set `PORT` in this file: the gateway and the worker would both use it.

### 3. Create the tables

Enable pgvector, then run every file in `db/migrations/` in number order:

```bash
export DATABASE_URL="your connection string"
psql "$DATABASE_URL" -c 'CREATE EXTENSION IF NOT EXISTS vector'
for f in db/migrations/*.sql; do psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f "$f"; done
```

### 4. Start the services

Use a separate terminal for each one, starting from the repository root.

**API gateway**, on port 3000:

```bash
cd backend/api-gateway
npm install
npm run dev
```

**Worker API**, on port 8000:

```bash
cd backend/ingestion
python3 -m venv .venv && source .venv/bin/activate
pip install -r requirements.txt
uvicorn app.main:app --port 8000
```

**Worker queue**, which does the indexing:

```bash
cd backend/ingestion
source .venv/bin/activate
celery -A app.celery_app worker --loglevel=info --concurrency=1
```

On Windows, add `--pool=solo` to the last command.

**Frontend**, on port 4200:

```bash
cd frontend
npm install
npm start
```

Open http://localhost:4200, sign in with GitHub and add a repository. The embedding model is downloaded the first time it's needed, so the first repository takes longer.

## Tests

**API gateway:** citations, streaming, search ranking, repository size, tokens and signing out.

```bash
cd backend/api-gateway
npm test
```

**Worker:** splitting code into chunks. Run it from `backend/ingestion`, with the virtual environment active.

```bash
cd backend/ingestion
source .venv/bin/activate
pip install pytest
python -m pytest
```

The tests need no database, Redis or API keys. GitHub Actions runs them, and a production build of the frontend, on every push to `main` and every pull request.

## Limits

| Action | Limit per user |
|---|---|
| AI tokens for questions and answer checks | 50,000 a day, resets at 00:00 UTC |
| Questions | 20 an hour |
| Answer checks | 20 an hour |
| Adding or re-indexing repositories | 10 an hour |
| Requested overviews | 5 a day |
| Size of a repository | 3,000 code files and 300 MB |

A follow-up question uses more tokens than a first question, because it makes one extra AI call. Overview tokens are recorded and shown, but don't count towards the daily token limit.

## API

Every `/api` route needs an `Authorization: Bearer <access token>` header.

<details>
<summary>All endpoints</summary>

| Method | Path | What it does |
|---|---|---|
| `GET` | `/auth/github?access=` | Start signing in with GitHub (`public` or `private`) |
| `GET` | `/auth/github/callback` | Finish signing in |
| `POST` | `/auth/refresh` | Get a new access token |
| `POST` | `/auth/logout` | Sign out and cancel the refresh token |
| `GET` | `/api/me` | Your profile |
| `PUT` | `/api/users/profile` | Update your profile |
| `DELETE` | `/api/users/private-access?deleteRepos=` | Turn off private access, and delete private repositories if `true` |
| `GET` | `/api/repos` | Your repositories |
| `POST` | `/api/repos` | Add and index a repository |
| `GET` | `/api/repos/:id` | One repository and its status |
| `DELETE` | `/api/repos/:id` | Delete a repository and its index |
| `POST` | `/api/repos/:id/reindex` | Index the latest version |
| `GET` | `/api/repos/:id/files` | File list |
| `GET` | `/api/repos/:id/files/content?path=` | One file |
| `GET` | `/api/repos/:id/overview` | The overview and its progress |
| `POST` | `/api/repos/:id/overview` | Write or rewrite the overview |
| `GET` | `/api/repos/tasks/:taskId` | Indexing task status |
| `POST` | `/api/query` | Ask a question (`repo_id`, `question`, optional `previous_ids`). The answer is streamed |
| `POST` | `/api/query/:id/verify` | Check a saved answer |
| `GET` | `/api/query/history` | Questions across all repositories |
| `GET` | `/api/query/:repo_id/history` | Questions for one repository |
| `GET` | `/api/query/stats` | Total questions asked |
| `GET` | `/api/query/usage` | Today's tokens and limit |
| `GET` | `/api/query/usage/history` | Tokens per day for the last 7 days |
| `GET` | `/api/notifications` | Repositories with new commits |
| `GET` | `/api/notifications/:repoId` | What changed (marks it as read) |
| `POST` | `/api/notifications/:repoId/dismiss` | Dismiss a notification |
| `POST` | `/webhooks/github` | GitHub push webhook (optional) |
| `GET` | `/health` | Health check |

`POST /api/query` replies with one JSON object per line: `{"text": "..."}` many times, then `{"done": {"id", "answer", "citations"}}`, or `{"error": "..."}` if the answer stops early.

</details>

## Project structure

```
RepoLens/
├── frontend/              Angular app
├── backend/
│   ├── api-gateway/       REST API, sign-in, search, answers, notifications
│   │   └── evaluation/    Search quality questions and script
│   └── ingestion/         Worker: indexing, embeddings, overview agent
├── db/migrations/         Database tables, run in number order
├── .github/workflows/     Tests and frontend deployment
└── vercel.json            Frontend build and API rewrites
```

## Deployment

- **Frontend:** `.github/workflows/deploy-frontend.yml` builds and deploys to Vercel when `frontend/` changes on `main`. `vercel.json` sends `/api` and `/auth` requests to the hosted API, so change the address there if you host your own.
- **Backend:** `backend/api-gateway` and `backend/ingestion` each have a `DockerFile`, and run as two separate services on Render. The worker image downloads the embedding model while it builds, and runs the API and the queue in one container.
- **Settings for the live site:** set these on the API gateway. The first two must use the address of your **frontend**, because the sign-in cookies belong to it.

  | Variable | Value |
  |---|---|
  | `FRONTEND_URL` | `https://<your frontend>`, without a `/` at the end |
  | `GITHUB_CALLBACK_URL` | `https://<your frontend>/auth/github/callback`, the same as in your GitHub OAuth app |
  | `WORKER_URL` | `https://<your worker>` |
  | `NODE_ENV` | `production`, so cookies are only sent over HTTPS |

- `frontend/src/app/core/services/socket.service.ts` also contains the address of the hosted API. Change it if you host your own.
- On a free Render plan the worker sleeps when it isn't used. The first question after that can take a minute or more, and the API keeps trying for up to 90 seconds.
- Run new migrations **before** deploying code that needs them.
- For faster update notifications, add a webhook to your GitHub repository: `https://<your API>/webhooks/github`, content type `application/json`, push events only, with the same secret as `GITHUB_WEBHOOK_SECRET`.

## Security

- Access tokens last 15 minutes. Refresh tokens last 7 days in an `httpOnly` cookie.
- Signing out cancels the refresh token on the server, so a copied one stops working. Only a hash of it is kept in Redis, until the token would have expired. Other devices stay signed in. An access token that was already issued works until its 15 minutes are over.
- If Redis can't be reached, sessions are not refreshed, because a cancelled token could not be recognised.
- GitHub tokens are encrypted with AES-256-GCM before they are saved.
- Private repositories are optional. RepoLens asks GitHub for the `repo` scope only when you allow private access, at sign-in or later. GitHub's scope also includes write access, but RepoLens only reads. You can turn it off in **Settings › GitHub access**.
- Code from your repositories is sent to Groq to answer questions and write overviews. Keep that in mind for private code.

## Screenshots

<img width="1162" height="779" alt="image" src="https://github.com/user-attachments/assets/d0fd652f-eca0-41bc-80ee-8e1244a4d001" />
<img width="1439" height="774" alt="image" src="https://github.com/user-attachments/assets/6d15d945-8c98-42aa-a429-566276c3d0e7" />