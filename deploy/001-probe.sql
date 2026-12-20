CREATE TABLE IF NOT EXISTS probe_receipts (
    id text PRIMARY KEY,
    created_at timestamptz NOT NULL DEFAULT now()
);
