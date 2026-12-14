-- Migration: Create attachments table for Cloudinary storage and drop legacy base64 column
CREATE EXTENSION IF NOT EXISTS "pgcrypto";

CREATE TABLE IF NOT EXISTS attachments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  context_id TEXT,
  url TEXT NOT NULL,
  public_id TEXT NOT NULL,
  filename TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  size_bytes INTEGER NOT NULL,
  uploaded_by TEXT NOT NULL,
  last_accessed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  is_expired BOOLEAN NOT NULL DEFAULT false,
  expired_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_attachments_context ON attachments(context_id);
CREATE INDEX IF NOT EXISTS idx_attachments_last_accessed ON attachments(last_accessed_at);

-- Drop obsolete Base64 data column from chat_attachments
ALTER TABLE chat_attachments DROP COLUMN IF EXISTS data;
