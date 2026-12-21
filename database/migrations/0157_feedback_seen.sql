-- When an admin first viewed this feedback; clears the navigation badge without changing its handling status.
ALTER TABLE feedback ADD COLUMN seen_at timestamptz;
