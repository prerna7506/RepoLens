UPDATE repos SET updated_at = created_at WHERE updated_at IS NULL;

ALTER TABLE repos ALTER COLUMN updated_at SET DEFAULT now();

CREATE OR REPLACE FUNCTION set_repos_updated_at() RETURNS trigger AS $$
BEGIN
    NEW.updated_at := now();
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS repos_set_updated_at ON repos;
CREATE TRIGGER repos_set_updated_at
    BEFORE UPDATE ON repos
    FOR EACH ROW EXECUTE FUNCTION set_repos_updated_at();