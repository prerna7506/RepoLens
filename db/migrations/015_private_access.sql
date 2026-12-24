-- What each user allowed on GitHub, e.g. 'read:user' or 'read:user,repo'
ALTER TABLE users ADD COLUMN IF NOT EXISTS github_scopes TEXT;

-- Until now every sign-in asked for private access
UPDATE users SET github_scopes = 'read:user,repo'
WHERE github_token_enc IS NOT NULL AND github_scopes IS NULL;

-- NULL = added before this was recorded
ALTER TABLE repos ADD COLUMN IF NOT EXISTS is_private BOOLEAN;