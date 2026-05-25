-- ============================================================
-- Qwick — Web Push subscriptions
-- Run this migration in Supabase SQL Editor
-- ============================================================

CREATE TABLE IF NOT EXISTS push_subscriptions (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  queue_id UUID REFERENCES queues(id) ON DELETE CASCADE,
  customer_id UUID REFERENCES customers(id) ON DELETE CASCADE,
  queue_slug TEXT,
  queue_name TEXT,
  role TEXT NOT NULL CHECK (role IN ('customer', 'admin')),
  endpoint TEXT NOT NULL UNIQUE,
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL,
  user_agent TEXT,
  locale TEXT,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  last_seen TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_push_subscriptions_queue ON push_subscriptions(queue_id);
CREATE INDEX IF NOT EXISTS idx_push_subscriptions_active ON push_subscriptions(is_active);

ALTER TABLE push_subscriptions ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "push_subscriptions_no_direct_select" ON push_subscriptions;
CREATE POLICY "push_subscriptions_no_direct_select"
  ON push_subscriptions FOR SELECT
  USING (FALSE);

DROP POLICY IF EXISTS "push_subscriptions_no_direct_write" ON push_subscriptions;
CREATE POLICY "push_subscriptions_no_direct_write"
  ON push_subscriptions FOR ALL
  USING (FALSE)
  WITH CHECK (FALSE);

CREATE OR REPLACE FUNCTION upsert_push_subscription(
  p_role TEXT,
  p_queue_id UUID,
  p_customer_id UUID,
  p_queue_slug TEXT,
  p_queue_name TEXT,
  p_endpoint TEXT,
  p_p256dh TEXT,
  p_auth TEXT,
  p_user_agent TEXT DEFAULT NULL,
  p_locale TEXT DEFAULT NULL
)
RETURNS BOOLEAN AS $$
DECLARE
  v_customer_queue UUID;
BEGIN
  IF p_role NOT IN ('customer', 'admin') THEN
    RAISE EXCEPTION 'INVALID_ROLE';
  END IF;

  IF p_endpoint IS NULL OR LENGTH(TRIM(p_endpoint)) = 0 THEN
    RAISE EXCEPTION 'INVALID_ENDPOINT';
  END IF;

  IF p_queue_id IS NOT NULL THEN
    PERFORM 1 FROM queues WHERE id = p_queue_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'QUEUE_NOT_FOUND'; END IF;
  END IF;

  IF p_customer_id IS NOT NULL THEN
    SELECT queue_id INTO v_customer_queue FROM customers WHERE id = p_customer_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'CUSTOMER_NOT_FOUND'; END IF;
    IF p_queue_id IS NULL OR v_customer_queue <> p_queue_id THEN
      RAISE EXCEPTION 'CUSTOMER_QUEUE_MISMATCH';
    END IF;
  END IF;

  INSERT INTO push_subscriptions (
    role, queue_id, customer_id, queue_slug, queue_name,
    endpoint, p256dh, auth, user_agent, locale, is_active, last_seen, updated_at
  )
  VALUES (
    p_role, p_queue_id, p_customer_id, p_queue_slug, p_queue_name,
    p_endpoint, p_p256dh, p_auth, p_user_agent, p_locale, TRUE, NOW(), NOW()
  )
  ON CONFLICT (endpoint)
  DO UPDATE SET
    role = EXCLUDED.role,
    queue_id = EXCLUDED.queue_id,
    customer_id = EXCLUDED.customer_id,
    queue_slug = EXCLUDED.queue_slug,
    queue_name = EXCLUDED.queue_name,
    p256dh = EXCLUDED.p256dh,
    auth = EXCLUDED.auth,
    user_agent = EXCLUDED.user_agent,
    locale = EXCLUDED.locale,
    is_active = TRUE,
    last_seen = NOW(),
    updated_at = NOW();

  RETURN TRUE;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER;

CREATE OR REPLACE FUNCTION deactivate_push_subscription(p_endpoint TEXT)
RETURNS BOOLEAN AS $$
BEGIN
  UPDATE push_subscriptions
  SET is_active = FALSE, updated_at = NOW()
  WHERE endpoint = p_endpoint;
  RETURN TRUE;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER;

GRANT EXECUTE ON FUNCTION upsert_push_subscription TO anon, authenticated;
GRANT EXECUTE ON FUNCTION deactivate_push_subscription TO anon, authenticated;
GRANT SELECT ON push_subscriptions TO service_role;

