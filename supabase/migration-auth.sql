-- ============================================================
-- Qwick — Auth Migration (run on existing database)
-- Enables email/password admin accounts via Supabase Auth
-- ============================================================

-- Drop old PIN-based admin functions
DROP FUNCTION IF EXISTS admin_next_customer(UUID, TEXT);
DROP FUNCTION IF EXISTS admin_skip_customer(UUID, TEXT);
DROP FUNCTION IF EXISTS admin_recall_customer(UUID, TEXT);
DROP FUNCTION IF EXISTS admin_set_queue_status(UUID, TEXT, queue_status);
DROP FUNCTION IF EXISTS get_queue_stats(UUID, TEXT);
DROP FUNCTION IF EXISTS verify_admin_access(UUID, TEXT);
DROP FUNCTION IF EXISTS create_queue(TEXT, TEXT);

-- Cleanup: drop any create_queue overloads (newer versions)
DROP FUNCTION IF EXISTS create_queue(TEXT);
DROP FUNCTION IF EXISTS create_queue(TEXT, INT);
DROP FUNCTION IF EXISTS create_queue(TEXT, INT, INT);

-- Add owner to queues
ALTER TABLE queues ADD COLUMN IF NOT EXISTS owner_id UUID REFERENCES auth.users(id) ON DELETE CASCADE;
CREATE INDEX IF NOT EXISTS idx_queues_owner_id ON queues(owner_id);

-- Helper: verify logged-in user owns queue
CREATE OR REPLACE FUNCTION verify_queue_owner(p_queue_id UUID)
RETURNS BOOLEAN AS $$
BEGIN
  IF auth.uid() IS NULL THEN RETURN FALSE; END IF;
  RETURN EXISTS (
    SELECT 1 FROM queues WHERE id = p_queue_id AND owner_id = auth.uid()
  );
END;
$$ LANGUAGE plpgsql SECURITY DEFINER STABLE;

-- Create queue (authenticated only) — latest signature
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

  RETURN json_build_object(
    'id', v_queue.id, 'name', v_queue.name, 'slug', v_queue.slug,
    'status', v_queue.status, 'current_number', v_queue.current_number,
    'daily_limit', v_queue.daily_limit,
    'minutes_per_turn', v_queue.minutes_per_turn,
    'created_at', v_queue.created_at
  );
END;
$$ LANGUAGE plpgsql SECURITY DEFINER;

-- List my queues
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

-- Verify owner access to queue by id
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

-- Admin RPCs (auth-based, no PIN)
CREATE OR REPLACE FUNCTION admin_next_customer(p_queue_id UUID)
RETURNS JSON AS $$
DECLARE v_customer customers%ROWTYPE; v_queue queues%ROWTYPE;
BEGIN
  IF NOT verify_queue_owner(p_queue_id) THEN RAISE EXCEPTION 'UNAUTHORIZED'; END IF;
  UPDATE customers SET status = 'done', completed_at = NOW()
  WHERE queue_id = p_queue_id AND status = 'called';
  SELECT * INTO v_customer FROM customers
  WHERE queue_id = p_queue_id AND status = 'waiting'
  ORDER BY number ASC LIMIT 1;
  IF NOT FOUND THEN RETURN json_build_object('success', false, 'message', 'NO_WAITING'); END IF;
  UPDATE customers SET status = 'called', called_at = NOW()
  WHERE id = v_customer.id RETURNING * INTO v_customer;
  UPDATE queues SET current_number = v_customer.number
  WHERE id = p_queue_id RETURNING * INTO v_queue;
  RETURN json_build_object('success', true,
    'customer', json_build_object('id', v_customer.id, 'name', v_customer.name, 'number', v_customer.number, 'status', v_customer.status),
    'current_number', v_queue.current_number);
END;
$$ LANGUAGE plpgsql SECURITY DEFINER;

CREATE OR REPLACE FUNCTION admin_skip_customer(p_queue_id UUID)
RETURNS JSON AS $$
DECLARE v_customer customers%ROWTYPE;
BEGIN
  IF NOT verify_queue_owner(p_queue_id) THEN RAISE EXCEPTION 'UNAUTHORIZED'; END IF;
  SELECT * INTO v_customer FROM customers
  WHERE queue_id = p_queue_id AND status = 'called'
  ORDER BY called_at DESC LIMIT 1;
  IF NOT FOUND THEN RETURN json_build_object('success', false, 'message', 'NO_CALLED'); END IF;
  UPDATE customers SET status = 'skipped', completed_at = NOW()
  WHERE id = v_customer.id RETURNING * INTO v_customer;
  RETURN json_build_object('success', true,
    'customer', json_build_object('id', v_customer.id, 'name', v_customer.name, 'number', v_customer.number, 'status', v_customer.status));
END;
$$ LANGUAGE plpgsql SECURITY DEFINER;

CREATE OR REPLACE FUNCTION admin_recall_customer(p_queue_id UUID)
RETURNS JSON AS $$
DECLARE v_customer customers%ROWTYPE;
BEGIN
  IF NOT verify_queue_owner(p_queue_id) THEN RAISE EXCEPTION 'UNAUTHORIZED'; END IF;
  SELECT * INTO v_customer FROM customers
  WHERE queue_id = p_queue_id AND status = 'called'
  ORDER BY called_at DESC LIMIT 1;
  IF NOT FOUND THEN RETURN json_build_object('success', false, 'message', 'NO_CALLED'); END IF;
  UPDATE customers SET called_at = NOW() WHERE id = v_customer.id RETURNING * INTO v_customer;
  RETURN json_build_object('success', true,
    'customer', json_build_object('id', v_customer.id, 'name', v_customer.name, 'number', v_customer.number, 'status', v_customer.status));
END;
$$ LANGUAGE plpgsql SECURITY DEFINER;

CREATE OR REPLACE FUNCTION admin_set_queue_status(p_queue_id UUID, p_status queue_status)
RETURNS JSON AS $$
DECLARE v_queue queues%ROWTYPE;
BEGIN
  IF NOT verify_queue_owner(p_queue_id) THEN RAISE EXCEPTION 'UNAUTHORIZED'; END IF;
  UPDATE queues SET status = p_status WHERE id = p_queue_id RETURNING * INTO v_queue;
  RETURN json_build_object('success', true, 'status', v_queue.status);
END;
$$ LANGUAGE plpgsql SECURITY DEFINER;

CREATE OR REPLACE FUNCTION get_queue_stats(p_queue_id UUID)
RETURNS JSON AS $$
DECLARE v_waiting INT; v_completed_today INT; v_avg_wait NUMERIC;
BEGIN
  IF NOT verify_queue_owner(p_queue_id) THEN RAISE EXCEPTION 'UNAUTHORIZED'; END IF;
  SELECT COUNT(*) INTO v_waiting FROM customers WHERE queue_id = p_queue_id AND status = 'waiting';
  SELECT COUNT(*) INTO v_completed_today FROM customers
  WHERE queue_id = p_queue_id AND status IN ('done', 'skipped') AND completed_at >= CURRENT_DATE;
  SELECT COALESCE(AVG(EXTRACT(EPOCH FROM (called_at - joined_at)) / 60), 0) INTO v_avg_wait
  FROM customers WHERE queue_id = p_queue_id AND called_at IS NOT NULL AND joined_at >= CURRENT_DATE;
  RETURN json_build_object('waiting', v_waiting, 'completed_today', v_completed_today,
    'avg_wait_minutes', ROUND(v_avg_wait::NUMERIC, 1));
END;
$$ LANGUAGE plpgsql SECURITY DEFINER;

-- Permissions: admin RPCs for authenticated only
REVOKE EXECUTE ON FUNCTION create_queue FROM anon;
GRANT EXECUTE ON FUNCTION create_queue(TEXT, INT, INT) TO authenticated;
GRANT EXECUTE ON FUNCTION get_my_queues TO authenticated;
GRANT EXECUTE ON FUNCTION verify_owner_access TO authenticated;
GRANT EXECUTE ON FUNCTION admin_next_customer(UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION admin_skip_customer(UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION admin_recall_customer(UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION admin_set_queue_status(UUID, queue_status) TO authenticated;
GRANT EXECUTE ON FUNCTION get_queue_stats(UUID) TO authenticated;

-- Drop old PIN-based overloads if exist (optional cleanup)
DROP FUNCTION IF EXISTS verify_admin_pin(UUID, TEXT);
DROP FUNCTION IF EXISTS verify_admin_access(UUID, TEXT);
