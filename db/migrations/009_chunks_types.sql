ALTER TABLE chunks DROP CONSTRAINT IF EXISTS chunks_type_check;
ALTER TABLE chunks ADD CONSTRAINT chunks_type_check CHECK (type IN
  ('function','class','method','import','comment_block','module','block','section','cell'));