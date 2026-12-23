-- Tokens used per user, per UTC day
CREATE TABLE IF NOT EXISTS token_usage (
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    day DATE NOT NULL,
    source TEXT NOT NULL CHECK (source IN ('chat','verify','overview')),
    tokens BIGINT NOT NULL DEFAULT 0,
    PRIMARY KEY (user_id, day, source)
);