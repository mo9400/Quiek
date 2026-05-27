/**
 * Qwick — Local Configuration (copy to config.local.js)
 * cp js/config.local.example.js js/config.local.js
 */
window.QWICK_CONFIG = {
  SUPABASE_URL: 'https://your-project.supabase.co',
  SUPABASE_ANON_KEY: 'your-anon-key-here',
  AVG_WAIT_PER_PERSON_MINUTES: 3,
  PUSH_VAPID_PUBLIC_KEY: 'your-vapid-public-key-here',
  // Optional: defaults to `${SUPABASE_URL}/functions/v1/send-push`
  PUSH_ENDPOINT: '',
  // Optional: public site URL for QR codes only (must match your Netlify URL, e.g. https://your-app.netlify.app/)
  // Leave empty on Netlify — display/admin links use the current domain automatically.
  PUBLIC_SITE_URL: '',
};
