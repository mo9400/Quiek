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
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE customers (
  id            UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  queue_id      UUID NOT NULL REFERENCES queues(id) ON DELETE CASCADE,
  name          TEXT NOT NULL,
  number        INT NOT NULL,
  status        customer_status NOT NULL DEFAULT 'waiting',
  joined_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  called_at     TIMESTAMPTZ,
  completed_at  TIMESTAMPTZ
);

-- ============================================================
-- INDEXES
-- ============================================================

CREATE INDEX idx_queues_slug ON queues(slug);
CREATE INDEX idx_queues_owner_id ON queues(owner_id);
CREATE INDEX idx_customers_queue_id ON customers(queue_id);
CREATE INDEX idx_customers_queue_status ON customers(queue_id, status);
CREATE INDEX idx_customers_queue_number ON customers(queue_id, number);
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

-- ============================================================
-- RPC: Create Queue (authenticated)
-- ============================================================

CREATE OR REPLACE FUNCTION create_queue(p_name TEXT)
RETURNS JSON AS $$
DECLARE
  v_slug TEXT;
  v_queue queues%ROWTYPE;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'NOT_AUTHENTICATED';
  END IF;

  v_slug := LOWER(REGEXP_REPLACE(p_name, '[^a-zA-Z0-9\u0600-\u06FF]+', '-', 'g'));
  v_slug := TRIM(BOTH '-' FROM v_slug);
  IF v_slug = '' OR LENGTH(v_slug) < 2 THEN v_slug := 'queue'; END IF;
  v_slug := v_slug || '-' || SUBSTR(MD5(RANDOM()::TEXT), 1, 6);

  INSERT INTO queues (name, slug, admin_pin, owner_id)
  VALUES (p_name, v_slug, '000000', auth.uid())
  RETURNING * INTO v_queue;

  RETURN json_build_object(
    'id', v_queue.id, 'name', v_queue.name, 'slug', v_queue.slug,
    'status', v_queue.status, 'current_number', v_queue.current_number,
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
    'current_number', v_queue.current_number
  );
END;
$$ LANGUAGE plpgsql SECURITY DEFINER STABLE;

-- ============================================================
-- RPC: Join Queue (Customer)
-- ============================================================

CREATE OR REPLACE FUNCTION join_queue(
  p_slug TEXT,
  p_name TEXT
)
RETURNS JSON AS $$
DECLARE
  v_queue queues%ROWTYPE;
  v_next_number INT;
  v_customer customers%ROWTYPE;
BEGIN
  SELECT * INTO v_queue FROM queues WHERE slug = p_slug;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'QUEUE_NOT_FOUND';
  END IF;

  IF v_queue.status != 'active' THEN
    RAISE EXCEPTION 'QUEUE_NOT_ACTIVE';
  END IF;

  -- Next number resets each UTC calendar day
  SELECT COALESCE(MAX(number), 0) + 1 INTO v_next_number
  FROM customers
  WHERE queue_id = v_queue.id
    AND (joined_at AT TIME ZONE 'UTC')::date = CURRENT_DATE;

  INSERT INTO customers (queue_id, name, number)
  VALUES (v_queue.id, TRIM(p_name), v_next_number)
  RETURNING * INTO v_customer;

  IF v_next_number = 1 THEN
    UPDATE queues SET current_number = 0 WHERE id = v_queue.id;
  END IF;

  RETURN json_build_object(
    'id', v_customer.id,
    'queue_id', v_customer.queue_id,
    'name', v_customer.name,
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
  SET status = 'skipped', completed_at = NOW()
  WHERE id = v_customer.id
  RETURNING * INTO v_customer;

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
  v_avg_wait NUMERIC;
BEGIN
  IF NOT verify_queue_owner(p_queue_id) THEN RAISE EXCEPTION 'UNAUTHORIZED'; END IF;

  SELECT COUNT(*) INTO v_waiting
  FROM customers
  WHERE queue_id = p_queue_id AND status = 'waiting'
    AND (joined_at AT TIME ZONE 'UTC')::date = CURRENT_DATE;

  SELECT COUNT(*) INTO v_completed_today
  FROM customers
  WHERE queue_id = p_queue_id
    AND status IN ('done', 'skipped')
    AND completed_at >= CURRENT_DATE;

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
    'avg_wait_minutes', ROUND(v_avg_wait::NUMERIC, 1)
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
BEGIN
  SELECT * INTO v_queue FROM queues WHERE slug = p_slug;

  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  RETURN json_build_object(
    'id', v_queue.id,
    'name', v_queue.name,
    'slug', v_queue.slug,
    'status', v_queue.status,
    'current_number', v_queue.current_number
  );
END;
$$ LANGUAGE plpgsql SECURITY DEFINER;

-- ============================================================
-- ROW LEVEL SECURITY
-- ============================================================

ALTER TABLE queues ENABLE ROW LEVEL SECURITY;
ALTER TABLE customers ENABLE ROW LEVEL SECURITY;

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

-- No direct UPDATE/DELETE for anon on either table (admin uses RPC)

-- ============================================================
-- REALTIME
-- ============================================================

ALTER PUBLICATION supabase_realtime ADD TABLE customers;
ALTER PUBLICATION supabase_realtime ADD TABLE queues;

-- ============================================================
-- GRANT RPC EXECUTE
-- ============================================================

GRANT EXECUTE ON FUNCTION create_queue(TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION get_my_queues TO authenticated;
GRANT EXECUTE ON FUNCTION verify_owner_access TO authenticated;
GRANT EXECUTE ON FUNCTION admin_next_customer(UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION admin_skip_customer(UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION admin_recall_customer(UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION admin_set_queue_status(UUID, queue_status) TO authenticated;
GRANT EXECUTE ON FUNCTION get_queue_stats(UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION join_queue TO anon, authenticated;
GRANT EXECUTE ON FUNCTION get_queue_by_slug TO anon, authenticated;
-- ============================================================
-- RPC: Public Wait Estimate (for customers)
-- ============================================================

CREATE OR REPLACE FUNCTION get_wait_estimate(p_slug TEXT)
RETURNS JSON AS $$
DECLARE
  v_queue_id UUID;
  v_avg NUMERIC;
  v_waiting INT;
BEGIN
  SELECT id INTO v_queue_id FROM queues WHERE slug = p_slug;
  IF NOT FOUND THEN RETURN NULL; END IF;

  SELECT COUNT(*) INTO v_waiting
  FROM customers
  WHERE queue_id = v_queue_id AND status = 'waiting'
    AND (joined_at AT TIME ZONE 'UTC')::date = CURRENT_DATE;

  SELECT COALESCE(
    AVG(EXTRACT(EPOCH FROM (called_at - joined_at)) / 60),
    3
  ) INTO v_avg
  FROM customers
  WHERE queue_id = v_queue_id
    AND called_at IS NOT NULL
    AND (joined_at AT TIME ZONE 'UTC')::date = CURRENT_DATE;

  IF v_avg < 1 THEN v_avg := 3; END IF;

  RETURN json_build_object(
    'avg_minutes', ROUND(v_avg::NUMERIC, 1),
    'waiting_count', v_waiting
  );
END;
$$ LANGUAGE plpgsql SECURITY DEFINER;

GRANT EXECUTE ON FUNCTION get_wait_estimate TO anon, authenticated;
