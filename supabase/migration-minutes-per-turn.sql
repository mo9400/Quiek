-- ============================================================
-- Qwick — Configurable minutes between turns (wait estimate)
-- Run in Supabase SQL Editor on an existing database
-- ============================================================

ALTER TABLE queues ADD COLUMN IF NOT EXISTS minutes_per_turn INT NOT NULL DEFAULT 5;

ALTER TABLE queues DROP CONSTRAINT IF EXISTS queues_minutes_per_turn_positive;
ALTER TABLE queues ADD CONSTRAINT queues_minutes_per_turn_positive
  CHECK (minutes_per_turn >= 1);

DROP FUNCTION IF EXISTS create_queue(TEXT);
DROP FUNCTION IF EXISTS create_queue(TEXT, INT);
DROP FUNCTION IF EXISTS create_queue(TEXT, INT, INT);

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

CREATE OR REPLACE FUNCTION get_wait_estimate(p_slug TEXT)
RETURNS JSON AS $$
DECLARE
  v_queue queues%ROWTYPE;
  v_avg NUMERIC;
  v_waiting INT;
BEGIN
  SELECT * INTO v_queue FROM queues WHERE slug = p_slug;
  IF NOT FOUND THEN RETURN NULL; END IF;

  SELECT COUNT(*) INTO v_waiting
  FROM customers
  WHERE queue_id = v_queue.id AND status = 'waiting'
    AND (joined_at AT TIME ZONE 'UTC')::date = CURRENT_DATE;

  v_avg := v_queue.minutes_per_turn;

  RETURN json_build_object(
    'avg_minutes', ROUND(v_avg::NUMERIC, 1),
    'waiting_count', v_waiting
  );
END;
$$ LANGUAGE plpgsql SECURITY DEFINER;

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

CREATE OR REPLACE FUNCTION get_queue_stats(p_queue_id UUID)
RETURNS JSON AS $$
DECLARE
  v_waiting INT;
  v_completed_today INT;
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

REVOKE EXECUTE ON FUNCTION create_queue(TEXT, INT, INT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION create_queue(TEXT, INT, INT) TO authenticated;
