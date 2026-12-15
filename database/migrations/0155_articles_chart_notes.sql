-- Factual numbers and benchmark tables extracted once from an article's chart images: {hash, extractedAt, notes}.
ALTER TABLE articles ADD COLUMN IF NOT EXISTS chart_notes jsonb;
