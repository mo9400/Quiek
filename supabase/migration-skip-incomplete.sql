-- ============================================================
-- Qwick — Skipped customers are incomplete (not counted as done)
-- Run in Supabase SQL Editor on an existing database
-- ============================================================

UPDATE customers
SET completed_at = NULL
WHERE status = 'skipped';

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

GRANT EXECUTE ON FUNCTION admin_restore_skipped(UUID, UUID) TO authenticated;
