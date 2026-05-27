-- ============================================================
-- Qwick — Queue Management System
-- Supabase Schema + RLS Policies + RPC Functions
-- ============================================================

-- Enable UUID extension
CREATE EXTENSION IF NOT EXISTS "uuid-ossp";

-- ============================================================
-- ENUMS
-- ============================================================

CREATE TYPE queue_status AS ENUM ('active', 'paused', 'closed');
CREATE TYPE customer_status AS ENUM ('waiting', 'called', 'skipped', 'done');

-- ============================================================
-- TABLES
-- ============================================================

CREATE TABLE queues (
  id            UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  name          TEXT NOT NULL,
  current_number INT NOT NULL DEFAULT 0,
  status        queue_status NOT NULL DEFAULT 'active',
  slug          TEXT NOT NULL UNIQUE,
  owner_id      UUID REFERENCES auth.users(id) ON DELETE CASCADE,
  admin_pin     TEXT NOT NULL DEFAULT '000000',
  daily_limit   INT,
  minutes_per_turn INT NOT NULL DEFAULT 5,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT queues_daily_limit_positive CHECK (daily_limit IS NULL OR daily_limit >= 1),
  CONSTRAINT queues_minutes_per_turn_positive CHECK (minutes_per_turn >= 1)
);

CREATE TABLE customers (
  id            UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  queue_id      UUID NOT NULL REFERENCES queues(id) ON DELETE CASCADE,
  name          TEXT NOT NULL,
  phone         TEXT,
  number        INT NOT NULL,
  status        customer_status NOT NULL DEFAULT 'waiting',
  joined_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  called_at     TIMESTAMPTZ,
  completed_at  TIMESTAMPTZ,
  whatsapp_notified_at TIMESTAMPTZ
);

CREATE TABLE queue_audit_logs (
  id            UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  queue_id      UUID NOT NULL REFERENCES queues(id) ON DELETE CASCADE,
  actor_id      UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  action        TEXT NOT NULL,
  details       JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ============================================================
-- INDEXES
-- ============================================================

CREATE INDEX idx_queues_slug ON queues(slug);
CREATE INDEX idx_queues_owner_id ON queues(owner_id);
CREATE INDEX idx_customers_queue_id ON customers(queue_id);
CREATE INDEX idx_customers_queue_status ON customers(queue_id, status);
CREATE INDEX idx_customers_queue_number ON customers(queue_id, number);
CREATE INDEX idx_audit_logs_queue_created ON queue_audit_logs(queue_id, created_at DESC);
CREATE UNIQUE INDEX customers_queue_number_per_day
  ON customers (queue_id, number, ((joined_at AT TIME ZONE 'UTC')::date));

-- ============================================================
-- TRIGGERS
-- ============================================================

CREATE OR REPLACE FUNCTION update_updated_at()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER queues_updated_at
  BEFORE UPDATE ON queues
  FOR EACH ROW EXECUTE FUNCTION update_updated_at();

-- ============================================================
-- HELPER: Verify queue owner (authenticated admin)
-- ============================================================

CREATE OR REPLACE FUNCTION verify_queue_owner(p_queue_id UUID)
RETURNS BOOLEAN AS $$
BEGIN
  IF auth.uid() IS NULL THEN RETURN FALSE; END IF;
  RETURN EXISTS (
    SELECT 1 FROM queues WHERE id = p_queue_id AND owner_id = auth.uid()
  );
END;
$$ LANGUAGE plpgsql SECURITY DEFINER STABLE;

CREATE OR REPLACE FUNCTION append_queue_audit_log(
  p_queue_id UUID,
  p_action TEXT,
  p_details JSONB DEFAULT '{}'::JSONB
)
RETURNS VOID AS $$
BEGIN
  INSERT INTO queue_audit_logs (queue_id, actor_id, action, details)
  VALUES (p_queue_id, auth.uid(), p_action, COALESCE(p_details, '{}'::JSONB));
END;
$$ LANGUAGE plpgsql SECURITY DEFINER;

-- ============================================================
-- RPC: Create Queue (authenticated)
-- ============================================================

CREATE OR REPLACE FUNCTION create_queue(
  p_name TEXT,
  p_daily_limit INT DEFAULT NULL,
  p_minutes_per_turn INT DEFAULT 5
)
RETURNS JSON AS $$
DECLARE
  v_slug TEXT;
  v_queue queues%ROWTYPE;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'NOT_AUTHENTICATED';
  END IF;

  IF p_daily_limit IS NOT NULL AND p_daily_limit < 1 THEN
    RAISE EXCEPTION 'INVALID_DAILY_LIMIT';
  END IF;

  IF p_minutes_per_turn IS NULL OR p_minutes_per_turn < 1 THEN
    RAISE EXCEPTION 'INVALID_MINUTES_PER_TURN';
  END IF;

  v_slug := LOWER(REGEXP_REPLACE(p_name, '[^a-zA-Z0-9\u0600-\u06FF]+', '-', 'g'));
  v_slug := TRIM(BOTH '-' FROM v_slug);
  IF v_slug = '' OR LENGTH(v_slug) < 2 THEN v_slug := 'queue'; END IF;
  v_slug := v_slug || '-' || SUBSTR(MD5(RANDOM()::TEXT), 1, 6);

  INSERT INTO queues (name, slug, admin_pin, owner_id, daily_limit, minutes_per_turn)
  VALUES (p_name, v_slug, '000000', auth.uid(), p_daily_limit, p_minutes_per_turn)
  RETURNING * INTO v_queue;

  PERFORM append_queue_audit_log(
    v_queue.id,
    'queue_created',
    jsonb_build_object(
      'name', v_queue.name,
      'daily_limit', v_queue.daily_limit,
      'minutes_per_turn', v_queue.minutes_per_turn
    )
  );

  RETURN json_build_object(
    'id', v_queue.id, 'name', v_queue.name, 'slug', v_queue.slug,
    'status', v_queue.status, 'current_number', v_queue.current_number,
    'daily_limit', v_queue.daily_limit,
    'minutes_per_turn', v_queue.minutes_per_turn,
    'created_at', v_queue.created_at
  );
END;
$$ LANGUAGE plpgsql SECURITY DEFINER;

-- ============================================================
-- RPC: List my queues
-- ============================================================

CREATE OR REPLACE FUNCTION get_my_queues()
RETURNS JSON AS $$
BEGIN
  IF auth.uid() IS NULL THEN RETURN '[]'::JSON; END IF;
  RETURN (
    SELECT COALESCE(json_agg(json_build_object(
      'id', q.id, 'name', q.name, 'slug', q.slug,
      'status', q.status, 'current_number', q.current_number,
      'daily_limit', q.daily_limit,
      'minutes_per_turn', q.minutes_per_turn,
      'created_at', q.created_at
    ) ORDER BY q.created_at DESC), '[]'::JSON)
    FROM queues q WHERE q.owner_id = auth.uid()
  );
END;
$$ LANGUAGE plpgsql SECURITY DEFINER STABLE;

-- ============================================================
-- RPC: Verify owner access
-- ============================================================

CREATE OR REPLACE FUNCTION verify_owner_access(p_queue_id UUID)
RETURNS JSON AS $$
DECLARE v_queue queues%ROWTYPE;
BEGIN
  IF NOT verify_queue_owner(p_queue_id) THEN
    RETURN json_build_object('valid', false);
  END IF;
  SELECT * INTO v_queue FROM queues WHERE id = p_queue_id;
  RETURN json_build_object(
    'valid', true, 'id', v_queue.id, 'name', v_queue.name,
    'slug', v_queue.slug, 'status', v_queue.status,
    'current_number', v_queue.current_number,
    'daily_limit', v_queue.daily_limit,
    'minutes_per_turn', v_queue.minutes_per_turn
  );
END;
$$ LANGUAGE plpgsql SECURITY DEFINER STABLE;

-- ============================================================
-- RPC: Join Queue (Customer)
-- ============================================================

CREATE OR REPLACE FUNCTION join_queue(
  p_slug TEXT,
  p_name TEXT,
  p_phone TEXT DEFAULT NULL
)
RETURNS JSON AS $$
DECLARE
  v_queue queues%ROWTYPE;
  v_next_number INT;
  v_customer customers%ROWTYPE;
  v_joined_today INT;
BEGIN
  SELECT * INTO v_queue FROM queues WHERE slug = p_slug;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'QUEUE_NOT_FOUND';
  END IF;

  IF v_queue.status != 'active' THEN
    RAISE EXCEPTION 'QUEUE_NOT_ACTIVE';
  END IF;

  IF v_queue.daily_limit IS NOT NULL THEN
    SELECT COUNT(*) INTO v_joined_today
    FROM customers
    WHERE queue_id = v_queue.id
      AND (joined_at AT TIME ZONE 'UTC')::date = CURRENT_DATE;

    IF v_joined_today >= v_queue.daily_limit THEN
      RAISE EXCEPTION 'DAILY_LIMIT_REACHED';
    END IF;
  END IF;

  -- Next number resets each UTC calendar day
  SELECT COALESCE(MAX(number), 0) + 1 INTO v_next_number
  FROM customers
  WHERE queue_id = v_queue.id
    AND (joined_at AT TIME ZONE 'UTC')::date = CURRENT_DATE;

  INSERT INTO customers (queue_id, name, phone, number)
  VALUES (v_queue.id, TRIM(p_name), NULLIF(TRIM(p_phone), ''), v_next_number)
  RETURNING * INTO v_customer;

  IF v_next_number = 1 THEN
    UPDATE queues SET current_number = 0 WHERE id = v_queue.id;
  END IF;

  RETURN json_build_object(
    'id', v_customer.id,
    'queue_id', v_customer.queue_id,
    'name', v_customer.name,
    'phone', v_customer.phone,
    'number', v_customer.number,
    'status', v_customer.status,
    'joined_at', v_customer.joined_at
  );
END;
$$ LANGUAGE plpgsql SECURITY DEFINER;

-- ============================================================
-- RPC: Admin — Next Customer
-- ============================================================

CREATE OR REPLACE FUNCTION admin_next_customer(p_queue_id UUID)
RETURNS JSON AS $$
DECLARE
  v_customer customers%ROWTYPE;
  v_queue queues%ROWTYPE;
BEGIN
  IF NOT verify_queue_owner(p_queue_id) THEN RAISE EXCEPTION 'UNAUTHORIZED'; END IF;

  UPDATE customers
  SET status = 'done', completed_at = NOW()
  WHERE queue_id = p_queue_id AND status = 'called'
    AND (called_at AT TIME ZONE 'UTC')::date = CURRENT_DATE;

  SELECT * INTO v_customer
  FROM customers
  WHERE queue_id = p_queue_id AND status = 'waiting'
    AND (joined_at AT TIME ZONE 'UTC')::date = CURRENT_DATE
  ORDER BY number ASC
  LIMIT 1;

  IF NOT FOUND THEN
    RETURN json_build_object('success', false, 'message', 'NO_WAITING');
  END IF;

  UPDATE customers
  SET status = 'called', called_at = NOW()
  WHERE id = v_customer.id
  RETURNING * INTO v_customer;

  UPDATE queues
  SET current_number = v_customer.number
  WHERE id = p_queue_id
  RETURNING * INTO v_queue;

  PERFORM append_queue_audit_log(
    p_queue_id,
    'next_customer',
    jsonb_build_object(
      'customer_id', v_customer.id,
      'customer_name', v_customer.name,
      'number', v_customer.number
    )
  );

  RETURN json_build_object(
    'success', true,
    'customer', json_build_object(
      'id', v_customer.id,
      'name', v_customer.name,
      'number', v_customer.number,
      'status', v_customer.status
    ),
    'current_number', v_queue.current_number
  );
END;
$$ LANGUAGE plpgsql SECURITY DEFINER;

-- ============================================================
-- RPC: Admin — Skip Customer
-- ============================================================

CREATE OR REPLACE FUNCTION admin_skip_customer(p_queue_id UUID)
RETURNS JSON AS $$
DECLARE
  v_customer customers%ROWTYPE;
BEGIN
  IF NOT verify_queue_owner(p_queue_id) THEN RAISE EXCEPTION 'UNAUTHORIZED'; END IF;

  SELECT * INTO v_customer
  FROM customers
  WHERE queue_id = p_queue_id AND status = 'called'
    AND (called_at AT TIME ZONE 'UTC')::date = CURRENT_DATE
  ORDER BY called_at DESC
  LIMIT 1;

  IF NOT FOUND THEN
    RETURN json_build_object('success', false, 'message', 'NO_CALLED');
  END IF;

  UPDATE customers
  SET status = 'skipped', completed_at = NULL
  WHERE id = v_customer.id
  RETURNING * INTO v_customer;

  PERFORM append_queue_audit_log(
    p_queue_id,
    'skip_customer',
    jsonb_build_object(
      'customer_id', v_customer.id,
      'customer_name', v_customer.name,
      'number', v_customer.number
    )
  );

  RETURN json_build_object(
    'success', true,
    'customer', json_build_object(
      'id', v_customer.id,
      'name', v_customer.name,
      'number', v_customer.number,
      'status', v_customer.status
    )
  );
END;
$$ LANGUAGE plpgsql SECURITY DEFINER;

-- ============================================================
-- RPC: Admin — Recall Customer
-- ============================================================

CREATE OR REPLACE FUNCTION admin_recall_customer(p_queue_id UUID)
RETURNS JSON AS $$
DECLARE
  v_customer customers%ROWTYPE;
BEGIN
  IF NOT verify_queue_owner(p_queue_id) THEN RAISE EXCEPTION 'UNAUTHORIZED'; END IF;

  SELECT * INTO v_customer
  FROM customers
  WHERE queue_id = p_queue_id AND status = 'called'
    AND (called_at AT TIME ZONE 'UTC')::date = CURRENT_DATE
  ORDER BY called_at DESC
  LIMIT 1;

  IF NOT FOUND THEN
    RETURN json_build_object('success', false, 'message', 'NO_CALLED');
  END IF;

  UPDATE customers
  SET called_at = NOW()
  WHERE id = v_customer.id
  RETURNING * INTO v_customer;

  PERFORM append_queue_audit_log(
    p_queue_id,
    'recall_customer',
    jsonb_build_object(
      'customer_id', v_customer.id,
      'customer_name', v_customer.name,
      'number', v_customer.number
    )
  );

  RETURN json_build_object(
    'success', true,
    'customer', json_build_object(
      'id', v_customer.id,
      'name', v_customer.name,
      'number', v_customer.number,
      'status', v_customer.status
    )
  );
END;
$$ LANGUAGE plpgsql SECURITY DEFINER;

-- ============================================================
-- RPC: Admin — Restore skipped customer to called
-- ============================================================

CREATE OR REPLACE FUNCTION admin_restore_skipped(p_queue_id UUID, p_customer_id UUID)
RETURNS JSON AS $$
DECLARE
  v_customer customers%ROWTYPE;
  v_queue queues%ROWTYPE;
BEGIN
  IF NOT verify_queue_owner(p_queue_id) THEN RAISE EXCEPTION 'UNAUTHORIZED'; END IF;

  IF EXISTS (
    SELECT 1 FROM customers
    WHERE queue_id = p_queue_id AND status = 'called'
      AND (called_at AT TIME ZONE 'UTC')::date = CURRENT_DATE
      AND id != p_customer_id
  ) THEN
    RETURN json_build_object('success', false, 'message', 'ALREADY_SERVING');
  END IF;

  UPDATE customers
  SET status = 'called', called_at = NOW(), completed_at = NULL
  WHERE id = p_customer_id
    AND queue_id = p_queue_id
    AND status = 'skipped'
    AND completed_at IS NULL
    AND (joined_at AT TIME ZONE 'UTC')::date = CURRENT_DATE
  RETURNING * INTO v_customer;

  IF NOT FOUND THEN
    RETURN json_build_object('success', false, 'message', 'NOT_SKIPPED');
  END IF;

  UPDATE queues
  SET current_number = v_customer.number
  WHERE id = p_queue_id
  RETURNING * INTO v_queue;

  PERFORM append_queue_audit_log(
    p_queue_id,
    'restore_skipped',
    jsonb_build_object(
      'customer_id', v_customer.id,
      'customer_name', v_customer.name,
      'number', v_customer.number
    )
  );

  RETURN json_build_object(
    'success', true,
    'customer', json_build_object(
      'id', v_customer.id,
      'name', v_customer.name,
      'number', v_customer.number,
      'status', v_customer.status
    ),
    'current_number', v_queue.current_number
  );
END;
$$ LANGUAGE plpgsql SECURITY DEFINER;

CREATE OR REPLACE FUNCTION admin_update_queue_settings(
  p_queue_id UUID,
  p_minutes_per_turn INT,
  p_daily_limit INT DEFAULT NULL
)
RETURNS JSON AS $$
DECLARE
  v_queue queues%ROWTYPE;
BEGIN
  IF NOT verify_queue_owner(p_queue_id) THEN RAISE EXCEPTION 'UNAUTHORIZED'; END IF;
  IF p_minutes_per_turn IS NULL OR p_minutes_per_turn < 1 THEN RAISE EXCEPTION 'INVALID_MINUTES_PER_TURN'; END IF;
  IF p_daily_limit IS NOT NULL AND p_daily_limit < 1 THEN RAISE EXCEPTION 'INVALID_DAILY_LIMIT'; END IF;

  UPDATE queues
  SET minutes_per_turn = p_minutes_per_turn,
      daily_limit = p_daily_limit
  WHERE id = p_queue_id
  RETURNING * INTO v_queue;

  PERFORM append_queue_audit_log(
    p_queue_id,
    'update_settings',
    jsonb_build_object(
      'minutes_per_turn', v_queue.minutes_per_turn,
      'daily_limit', v_queue.daily_limit
    )
  );

  RETURN json_build_object(
    'success', true,
    'minutes_per_turn', v_queue.minutes_per_turn,
    'daily_limit', v_queue.daily_limit
  );
END;
$$ LANGUAGE plpgsql SECURITY DEFINER;

CREATE OR REPLACE FUNCTION get_queue_audit_logs(p_queue_id UUID, p_limit INT DEFAULT 40)
RETURNS JSON AS $$
BEGIN
  IF NOT verify_queue_owner(p_queue_id) THEN RAISE EXCEPTION 'UNAUTHORIZED'; END IF;
  RETURN (
    SELECT COALESCE(json_agg(json_build_object(
      'id', l.id,
      'action', l.action,
      'details', l.details,
      'created_at', l.created_at
    ) ORDER BY l.created_at DESC), '[]'::JSON)
    FROM (
      SELECT *
      FROM queue_audit_logs
      WHERE queue_id = p_queue_id
      ORDER BY created_at DESC
      LIMIT GREATEST(COALESCE(p_limit, 40), 1)
    ) l
  );
END;
$$ LANGUAGE plpgsql SECURITY DEFINER STABLE;

-- ============================================================
-- RPC: Admin — Toggle Queue Status
-- ============================================================

CREATE OR REPLACE FUNCTION admin_set_queue_status(
  p_queue_id UUID,
  p_status queue_status
)
RETURNS JSON AS $$
DECLARE
  v_queue queues%ROWTYPE;
BEGIN
  IF NOT verify_queue_owner(p_queue_id) THEN RAISE EXCEPTION 'UNAUTHORIZED'; END IF;

  UPDATE queues
  SET status = p_status
  WHERE id = p_queue_id
  RETURNING * INTO v_queue;

  PERFORM append_queue_audit_log(
    p_queue_id,
    'set_status',
    jsonb_build_object('status', v_queue.status)
  );

  RETURN json_build_object(
    'success', true,
    'status', v_queue.status
  );
END;
$$ LANGUAGE plpgsql SECURITY DEFINER;

-- ============================================================
-- RPC: Get Queue Stats
-- ============================================================

CREATE OR REPLACE FUNCTION get_queue_stats(p_queue_id UUID)
RETURNS JSON AS $$
DECLARE
  v_waiting INT;
  v_completed_today INT;
  v_skipped_today INT;
  v_avg_wait NUMERIC;
  v_joined_today INT;
  v_daily_limit INT;
  v_minutes_per_turn INT;
BEGIN
  IF NOT verify_queue_owner(p_queue_id) THEN RAISE EXCEPTION 'UNAUTHORIZED'; END IF;

  SELECT daily_limit, minutes_per_turn
  INTO v_daily_limit, v_minutes_per_turn
  FROM queues WHERE id = p_queue_id;

  SELECT COUNT(*) INTO v_joined_today
  FROM customers
  WHERE queue_id = p_queue_id
    AND (joined_at AT TIME ZONE 'UTC')::date = CURRENT_DATE;

  SELECT COUNT(*) INTO v_waiting
  FROM customers
  WHERE queue_id = p_queue_id AND status = 'waiting'
    AND (joined_at AT TIME ZONE 'UTC')::date = CURRENT_DATE;

  SELECT COUNT(*) INTO v_completed_today
  FROM customers
  WHERE queue_id = p_queue_id AND status = 'done'
    AND completed_at IS NOT NULL
    AND (completed_at AT TIME ZONE 'UTC')::date = CURRENT_DATE;

  SELECT COUNT(*) INTO v_skipped_today
  FROM customers
  WHERE queue_id = p_queue_id AND status = 'skipped'
    AND completed_at IS NULL
    AND (joined_at AT TIME ZONE 'UTC')::date = CURRENT_DATE;

  SELECT COALESCE(
    AVG(EXTRACT(EPOCH FROM (called_at - joined_at)) / 60),
    0
  ) INTO v_avg_wait
  FROM customers
  WHERE queue_id = p_queue_id
    AND called_at IS NOT NULL
    AND (joined_at AT TIME ZONE 'UTC')::date = CURRENT_DATE;

  RETURN json_build_object(
    'waiting', v_waiting,
    'completed_today', v_completed_today,
    'skipped_today', v_skipped_today,
    'avg_wait_minutes', ROUND(v_avg_wait::NUMERIC, 1),
    'minutes_per_turn', v_minutes_per_turn,
    'joined_today', v_joined_today,
    'daily_limit', v_daily_limit,
    'limit_reached', (
      v_daily_limit IS NOT NULL
      AND v_joined_today >= v_daily_limit
    )
  );
END;
$$ LANGUAGE plpgsql SECURITY DEFINER;

-- ============================================================
-- RPC: Get Queue by Slug (public, safe fields)
-- ============================================================

CREATE OR REPLACE FUNCTION get_queue_by_slug(p_slug TEXT)
RETURNS JSON AS $$
DECLARE
  v_queue queues%ROWTYPE;
  v_joined_today INT;
BEGIN
  SELECT * INTO v_queue FROM queues WHERE slug = p_slug;

  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  SELECT COUNT(*) INTO v_joined_today
  FROM customers
  WHERE queue_id = v_queue.id
    AND (joined_at AT TIME ZONE 'UTC')::date = CURRENT_DATE;

  RETURN json_build_object(
    'id', v_queue.id,
    'name', v_queue.name,
    'slug', v_queue.slug,
    'status', v_queue.status,
    'current_number', v_queue.current_number,
    'daily_limit', v_queue.daily_limit,
    'joined_today', v_joined_today,
    'limit_reached', (
      v_queue.daily_limit IS NOT NULL
      AND v_joined_today >= v_queue.daily_limit
    )
  );
END;
$$ LANGUAGE plpgsql SECURITY DEFINER;

-- ============================================================
-- ROW LEVEL SECURITY
-- ============================================================

ALTER TABLE queues ENABLE ROW LEVEL SECURITY;
ALTER TABLE customers ENABLE ROW LEVEL SECURITY;
ALTER TABLE queue_audit_logs ENABLE ROW LEVEL SECURITY;

-- Queues: anon can read safe columns only (via column grants)
REVOKE ALL ON queues FROM anon, authenticated;
GRANT SELECT (id, name, current_number, status, slug, created_at, updated_at) ON queues TO anon, authenticated;

-- Customers: anon can read and insert
CREATE POLICY "customers_select_anon"
  ON customers FOR SELECT
  TO anon, authenticated
  USING (true);

CREATE POLICY "customers_insert_anon"
  ON customers FOR INSERT
  TO anon, authenticated
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM queues
      WHERE id = queue_id AND status = 'active'
    )
  );

-- Queues: anon can select (column-restricted)
CREATE POLICY "queues_select_anon"
  ON queues FOR SELECT
  TO anon, authenticated
  USING (true);

CREATE POLICY "audit_logs_select_owner"
  ON queue_audit_logs FOR SELECT
  TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM queues q
      WHERE q.id = queue_audit_logs.queue_id
        AND q.owner_id = auth.uid()
    )
  );

-- No direct UPDATE/DELETE for anon on either table (admin uses RPC)

-- ============================================================
-- REALTIME
-- ============================================================

ALTER PUBLICATION supabase_realtime ADD TABLE customers;
ALTER PUBLICATION supabase_realtime ADD TABLE queues;

-- ============================================================
-- GRANT RPC EXECUTE
-- ============================================================

GRANT EXECUTE ON FUNCTION create_queue(TEXT, INT, INT) TO authenticated;
GRANT EXECUTE ON FUNCTION get_my_queues TO authenticated;
GRANT EXECUTE ON FUNCTION verify_owner_access TO authenticated;
GRANT EXECUTE ON FUNCTION admin_next_customer(UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION admin_skip_customer(UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION admin_recall_customer(UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION admin_restore_skipped(UUID, UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION admin_update_queue_settings(UUID, INT, INT) TO authenticated;
GRANT EXECUTE ON FUNCTION admin_set_queue_status(UUID, queue_status) TO authenticated;
GRANT EXECUTE ON FUNCTION get_queue_stats(UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION get_queue_audit_logs(UUID, INT) TO authenticated;
GRANT EXECUTE ON FUNCTION join_queue(TEXT, TEXT, TEXT) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION get_queue_by_slug TO anon, authenticated;
-- ============================================================
-- RPC: Public Wait Estimate (for customers)
-- ============================================================

CREATE OR REPLACE FUNCTION get_wait_estimate(p_slug TEXT)
RETURNS JSON AS $$
DECLARE
  v_queue queues%ROWTYPE;
  v_waiting INT;
BEGIN
  SELECT * INTO v_queue FROM queues WHERE slug = p_slug;
  IF NOT FOUND THEN RETURN NULL; END IF;

  SELECT COUNT(*) INTO v_waiting
  FROM customers
  WHERE queue_id = v_queue.id AND status = 'waiting'
    AND (joined_at AT TIME ZONE 'UTC')::date = CURRENT_DATE;

  RETURN json_build_object(
    'avg_minutes', ROUND(v_queue.minutes_per_turn::NUMERIC, 1),
    'waiting_count', v_waiting
  );
END;
$$ LANGUAGE plpgsql SECURITY DEFINER;

GRANT EXECUTE ON FUNCTION get_wait_estimate TO anon, authenticated;
