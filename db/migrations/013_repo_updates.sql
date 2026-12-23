CREATE TABLE IF NOT EXISTS repo_updates (
    repo_id UUID PRIMARY KEY REFERENCES repos(id) ON DELETE CASCADE,
    base_sha TEXT,
    head_sha TEXT,
    commit_count INT,
    checked_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    found_at TIMESTAMPTZ,
    read_at TIMESTAMPTZ,
    dismissed_at TIMESTAMPTZ
);