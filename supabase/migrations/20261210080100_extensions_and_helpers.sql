-- =============================================================================
-- SARVAM 2027 — Migration 01: Extensions & Shared Timestamp Trigger Helpers
-- Government Polytechnic College, Ezhukone
-- All timestamps use `timestamptz` (UTC storage; Asia/Kolkata presentation).
-- =============================================================================

BEGIN;

CREATE SCHEMA IF NOT EXISTS extensions;
CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA extensions;

-- Shared BEFORE UPDATE trigger function for `updated_at` columns.
-- Uses safe `search_path` configuration per Phase 08 Section 26.
CREATE OR REPLACE FUNCTION public.set_updated_at()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
BEGIN
  NEW.updated_at := pg_catalog.now();
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.set_updated_at() FROM PUBLIC;

-- Append-only guard function preventing casual UPDATE or DELETE on audit_logs.
CREATE OR REPLACE FUNCTION public.prevent_audit_log_mutation()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $$
BEGIN
  RAISE EXCEPTION 'audit_logs is append-only; % operations are prohibited.', TG_OP
    USING ERRCODE = '42501';
END;
$$;

REVOKE ALL ON FUNCTION public.prevent_audit_log_mutation() FROM PUBLIC;

COMMIT;
