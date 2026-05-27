-- ============================================================
-- Qwick — Customer phone + WhatsApp near-turn notifications
-- Run in Supabase SQL Editor on an existing database
-- ============================================================

ALTER TABLE customers ADD COLUMN IF NOT EXISTS phone TEXT;
ALTER TABLE customers ADD COLUMN IF NOT EXISTS whatsapp_notified_at TIMESTAMPTZ;

DROP FUNCTION IF EXISTS join_queue(TEXT, TEXT);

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

GRANT EXECUTE ON FUNCTION join_queue(TEXT, TEXT, TEXT) TO anon, authenticated;

