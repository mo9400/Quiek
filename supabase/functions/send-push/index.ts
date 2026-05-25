/// <reference lib="esnext" />
/// <reference lib="dom" />

// These imports are valid in Supabase Edge Functions (Deno runtime).
// Some editors without Deno mode may show false module-resolution errors.
// @ts-ignore Deno URL import
import { serve } from "https://deno.land/std@0.224.0/http/server.ts";
// @ts-ignore Deno URL import
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
// @ts-ignore Deno npm: import
import webpush from "npm:web-push@3.6.7";

declare const Deno: {
  env: { get: (key: string) => string | undefined };
};

type PushEventType =
  | "admin_next_customer"
  | "admin_skip_customer"
  | "admin_recall_customer"
  | "admin_set_queue_status";

interface PushBody {
  queueId: string;
  queueSlug?: string;
  queueName?: string;
  eventType: PushEventType;
  customer?: { id?: string; name?: string; number?: number; status?: string };
  status?: string;
}

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

function json(status: number, body: unknown) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

function buildPayload(body: PushBody) {
  const queuePart = body.queueName ? ` (${body.queueName})` : "";
  const customerName = body.customer?.name || "Customer";
  const num = body.customer?.number ?? "-";

  if (body.eventType === "admin_next_customer") {
    return {
      title: "Qwick: Your turn now",
      body: `${customerName} #${num} is being served${queuePart}`,
      tag: `qwick-next-${num}`,
      url: `join.html?q=${encodeURIComponent(body.queueSlug || "")}`,
      vibrate: [260, 80, 260],
    };
  }

  if (body.eventType === "admin_recall_customer") {
    return {
      title: "Qwick: Recalled",
      body: `${customerName} #${num} has been recalled${queuePart}`,
      tag: `qwick-recall-${num}`,
      url: `join.html?q=${encodeURIComponent(body.queueSlug || "")}`,
      vibrate: [180, 70, 180],
    };
  }

  if (body.eventType === "admin_skip_customer") {
    return {
      title: "Qwick: Turn skipped",
      body: `${customerName} #${num} was skipped${queuePart}`,
      tag: `qwick-skip-${num}`,
      url: `join.html?q=${encodeURIComponent(body.queueSlug || "")}`,
      vibrate: [120, 60, 120],
    };
  }

  const statusText = body.status || "updated";
  return {
    title: "Qwick: Queue status",
    body: `Queue status changed to ${statusText}${queuePart}`,
    tag: `qwick-status-${statusText}`,
    url: `join.html?q=${encodeURIComponent(body.queueSlug || "")}`,
    vibrate: [100, 40, 100],
  };
}

serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return json(405, { error: "method_not_allowed" });

  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const serviceRole = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  const vapidPublicKey = Deno.env.get("PUSH_VAPID_PUBLIC_KEY");
  const vapidPrivateKey = Deno.env.get("PUSH_VAPID_PRIVATE_KEY");
  const vapidSubject = Deno.env.get("PUSH_VAPID_SUBJECT") || "mailto:admin@example.com";

  if (!supabaseUrl || !serviceRole || !vapidPublicKey || !vapidPrivateKey) {
    return json(500, { error: "missing_env" });
  }

  const authHeader = req.headers.get("Authorization") || "";
  const jwt = authHeader.startsWith("Bearer ") ? authHeader.slice(7) : "";
  if (!jwt) return json(401, { error: "missing_jwt" });

  const supabase = createClient(supabaseUrl, serviceRole);
  const { data: userData, error: userError } = await supabase.auth.getUser(jwt);
  if (userError || !userData.user) return json(401, { error: "invalid_jwt" });

  let body: PushBody;
  try {
    body = await req.json();
  } catch {
    return json(400, { error: "invalid_json" });
  }
  if (!body.queueId || !body.eventType) return json(400, { error: "missing_payload" });

  const { data: ownerQueue, error: ownerErr } = await supabase
    .from("queues")
    .select("id, owner_id")
    .eq("id", body.queueId)
    .single();

  if (ownerErr || !ownerQueue) return json(404, { error: "queue_not_found" });
  if (ownerQueue.owner_id !== userData.user.id) return json(403, { error: "not_queue_owner" });

  const { data: subscriptions, error: subsError } = await supabase
    .from("push_subscriptions")
    .select("id, endpoint, p256dh, auth")
    .eq("queue_id", body.queueId)
    .eq("is_active", true);

  if (subsError) return json(500, { error: "subscriptions_query_failed" });
  if (!subscriptions || subscriptions.length === 0) return json(200, { sent: 0, inactive: 0 });

  webpush.setVapidDetails(vapidSubject, vapidPublicKey, vapidPrivateKey);

  const payload = JSON.stringify(buildPayload(body));
  let sent = 0;
  let inactive = 0;

  for (const sub of subscriptions) {
    try {
      await webpush.sendNotification(
        {
          endpoint: sub.endpoint,
          keys: { p256dh: sub.p256dh, auth: sub.auth },
        },
        payload
      );
      sent += 1;
    } catch (err) {
      const statusCode = (err as { statusCode?: number })?.statusCode || 0;
      if (statusCode === 404 || statusCode === 410) {
        inactive += 1;
        await supabase.from("push_subscriptions").update({ is_active: false }).eq("id", sub.id);
      }
    }
  }

  return json(200, { sent, inactive });
});

