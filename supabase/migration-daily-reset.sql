-- ============================================================
-- Qwick — Daily queue number reset
-- Run in Supabase SQL Editor on an existing database
-- Numbers restart at 1 each UTC calendar day; admin/display
-- only serve customers who joined today.
-- ============================================================

-- Allow the same ticket number on different days
ALTER TABLE customers DROP CONSTRAINT IF EXISTS customers_queue_id_number_key;

DROP INDEX IF EXISTS customers_queue_number_per_day;
CREATE UNIQUE INDEX customers_queue_number_per_day
  ON customers (queue_id, number, ((joined_at AT TIME ZONE 'UTC')::date));

-- Close unfinished turns from previous days
UPDATE customers
SET status = 'skipped', completed_at = COALESCE(completed_at, NOW())
WHERE status IN ('waiting', 'called')
  AND (joined_at AT TIME ZONE 'UTC')::date < CURRENT_DATE;

UPDATE queues q
SET current_number = COALESCE((
  SELECT c.number FROM customers c
  WHERE c.queue_id = q.id AND c.status = 'called'
    AND (c.called_at AT TIME ZONE 'UTC')::date = CURRENT_DATE
  ORDER BY c.called_at DESC NULLS LAST
  LIMIT 1
), 0);

-- ============================================================
-- RPC: Join Queue — next number is per day
-- ============================================================

CREATE OR REPLACE FUNCTION join_queue(p_slug TEXT, p_name TEXT)
RETURNS JSON AS $$
DECLARE
  v_queue queues%ROWTYPE;
  v_next_number INT;
  v_customer customers%ROWTYPE;
BEGIN
  SELECT * INTO v_queue FROM queues WHERE slug = p_slug;
  IF NOT FOUND THEN RAISE EXCEPTION 'QUEUE_NOT_FOUND'; END IF;
  IF v_queue.status != 'active' THEN RAISE EXCEPTION 'QUEUE_NOT_ACTIVE'; END IF;

  IF v_queue.daily_limit IS NOT NULL THEN
    IF (
      SELECT COUNT(*) FROM customers
      WHERE queue_id = v_queue.id
        AND (joined_at AT TIME ZONE 'UTC')::date = CURRENT_DATE
    ) >= v_queue.daily_limit THEN
      RAISE EXCEPTION 'DAILY_LIMIT_REACHED';
    END IF;
  END IF;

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
-- Admin RPCs — today only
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
    'avg_minutes', ROUND(COALESCE(v_queue.minutes_per_turn, 5)::NUMERIC, 1),
    'waiting_count', v_waiting
  );
END;
$$ LANGUAGE plpgsql SECURITY DEFINER;
