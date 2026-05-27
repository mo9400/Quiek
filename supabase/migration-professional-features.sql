-- ============================================================
-- Qwick — Professional features migration
-- Adds: queue settings RPC, audit logs, CSV-ready data flow
-- ============================================================

CREATE TABLE IF NOT EXISTS queue_audit_logs (
  id            UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  queue_id      UUID NOT NULL REFERENCES queues(id) ON DELETE CASCADE,
  actor_id      UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  action        TEXT NOT NULL,
  details       JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_audit_logs_queue_created
  ON queue_audit_logs(queue_id, created_at DESC);

ALTER TABLE queue_audit_logs ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "audit_logs_select_owner" ON queue_audit_logs;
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

GRANT EXECUTE ON FUNCTION admin_update_queue_settings(UUID, INT, INT) TO authenticated;
GRANT EXECUTE ON FUNCTION get_queue_audit_logs(UUID, INT) TO authenticated;

