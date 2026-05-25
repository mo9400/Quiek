/**
 * Qwick — Web Push subscription + dispatch helpers
 */
(function () {
  var swRegistration = null;
  var subscribing = false;

  function cfg() { return window.QWICK_CONFIG || {}; }

  function isPushSupported() {
    return (
      typeof window !== 'undefined' &&
      'serviceWorker' in navigator &&
      'PushManager' in window &&
      typeof Notification !== 'undefined'
    );
  }

  function getPushEndpoint() {
    var c = cfg();
    if (c.PUSH_ENDPOINT) return c.PUSH_ENDPOINT;
    if (!c.SUPABASE_URL) return '';
    return String(c.SUPABASE_URL).replace(/\/+$/, '') + '/functions/v1/send-push';
  }

  function urlBase64ToUint8Array(base64String) {
    var padding = '='.repeat((4 - base64String.length % 4) % 4);
    var base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
    var rawData = atob(base64);
    var outputArray = new Uint8Array(rawData.length);
    for (var i = 0; i < rawData.length; ++i) outputArray[i] = rawData.charCodeAt(i);
    return outputArray;
  }

  function registerServiceWorker() {
    if (swRegistration) return Promise.resolve(swRegistration);
    return navigator.serviceWorker.register('sw.js').then(function (reg) {
      swRegistration = reg;
      return reg;
    });
  }

  function ensurePermission() {
    if (Notification.permission === 'granted') return Promise.resolve(true);
    if (Notification.permission === 'denied') return Promise.resolve(false);
    return Notification.requestPermission().then(function (p) { return p === 'granted'; });
  }

  function upsertSubscription(role, queueId, customerId, queueSlug, queueName) {
    if (!isPushSupported()) return Promise.resolve(false);
    if (subscribing) return Promise.resolve(false);
    subscribing = true;

    var c = cfg();
    if (!c.PUSH_VAPID_PUBLIC_KEY) {
      subscribing = false;
      return Promise.resolve(false);
    }

    var db = window.QwickDB && QwickDB.getClient ? QwickDB.getClient() : null;
    if (!db) {
      subscribing = false;
      return Promise.resolve(false);
    }

    return ensurePermission().then(function (allowed) {
      if (!allowed) return false;
      return registerServiceWorker().then(function (reg) {
        return reg.pushManager.getSubscription().then(function (existing) {
          if (existing) return existing;
          return reg.pushManager.subscribe({
            userVisibleOnly: true,
            applicationServerKey: urlBase64ToUint8Array(c.PUSH_VAPID_PUBLIC_KEY),
          });
        });
      }).then(function (subscription) {
        var json = subscription.toJSON();
        return db.rpc('upsert_push_subscription', {
          p_role: role,
          p_queue_id: queueId || null,
          p_customer_id: customerId || null,
          p_queue_slug: queueSlug || null,
          p_queue_name: queueName || null,
          p_endpoint: json.endpoint,
          p_p256dh: json.keys && json.keys.p256dh || '',
          p_auth: json.keys && json.keys.auth || '',
          p_user_agent: navigator.userAgent || '',
          p_locale: (navigator.language || '').slice(0, 16),
        }).then(function (res) {
          if (res.error) throw res.error;
          return true;
        });
      });
    }).catch(function (err) {
      console.warn('[QwickPush] subscribe failed:', err && err.message ? err.message : err);
      return false;
    }).finally(function () {
      subscribing = false;
    });
  }

  function dispatchFromAdmin(payload) {
    if (!isPushSupported()) return Promise.resolve(false);
    var db = window.QwickDB && QwickDB.getClient ? QwickDB.getClient() : null;
    if (!db) return Promise.resolve(false);
    var endpoint = getPushEndpoint();
    if (!endpoint) return Promise.resolve(false);

    return db.auth.getSession().then(function (s) {
      var token = s && s.data && s.data.session && s.data.session.access_token;
      if (!token) return false;
      return fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer ' + token,
        },
        body: JSON.stringify(payload || {}),
      }).then(function (r) {
        if (!r.ok) throw new Error('push_dispatch_failed');
        return true;
      });
    }).catch(function (err) {
      console.warn('[QwickPush] dispatch failed:', err && err.message ? err.message : err);
      return false;
    });
  }

  window.QwickPush = {
    isSupported: isPushSupported,
    subscribeCustomer: function (args) {
      args = args || {};
      return upsertSubscription('customer', args.queueId, args.customerId, args.queueSlug, args.queueName);
    },
    subscribeAdmin: function (args) {
      args = args || {};
      return upsertSubscription('admin', args.queueId, null, args.queueSlug, args.queueName);
    },
    dispatchFromAdmin: dispatchFromAdmin,
  };
})();

