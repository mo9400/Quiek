/**
 * Qwick — Supabase Configuration
 * Set your credentials here or via window.QWICK_CONFIG before loading this script.
 */
(function () {
  const defaults = {
    SUPABASE_URL: '',
    SUPABASE_ANON_KEY: '',
    AVG_WAIT_PER_PERSON_MINUTES: 3,
    /** Optional: public site URL for QR (e.g. https://yourdomain.com/qwick/) */
    PUBLIC_SITE_URL: '',
    /** Web Push (VAPID public key) */
    PUSH_VAPID_PUBLIC_KEY: '',
    /** Optional override for push dispatch endpoint */
    PUSH_ENDPOINT: '',
    /** Developer credit — WhatsApp contact link */
    DEVELOPER_WHATSAPP_URL: 'https://wa.me/+963981061026',
  };

  const env = typeof window !== 'undefined' && window.QWICK_CONFIG
    ? window.QWICK_CONFIG
    : {};

  window.QWICK_CONFIG = { ...defaults, ...env };
})();
