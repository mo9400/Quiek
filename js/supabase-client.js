/**
 * Qwick — Supabase Client Singleton
 */
(function () {
  let client = null;

  window.QwickDB = {
    getClient() {
      if (client) return client;

      const { SUPABASE_URL, SUPABASE_ANON_KEY } = window.QWICK_CONFIG;

      if (!SUPABASE_URL || !SUPABASE_ANON_KEY) {
        console.error('[Qwick] Missing SUPABASE_URL or SUPABASE_ANON_KEY in config.');
        return null;
      }

      client = supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
        realtime: {
          params: { eventsPerSecond: 10 },
        },
      });

      return client;
    },
  };
})();
