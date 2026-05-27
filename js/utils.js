/**
 * Qwick — Shared Queue Utilities
 */
(function () {
  window.QwickUtils = {
    getSlug() {
      const params = new URLSearchParams(window.location.search);
      return params.get('q') || params.get('slug') || '';
    },

    getBasePath() {
      var path = window.location.pathname;
      var base = path.substring(0, path.lastIndexOf('/') + 1);
      if (!base || base === '/') return './';
      return base;
    },

    getSiteBaseUrl() {
      const cfg = window.QWICK_CONFIG || {};
      if (cfg.PUBLIC_SITE_URL) {
        const base = String(cfg.PUBLIC_SITE_URL).trim();
        return base.endsWith('/') ? base : base + '/';
      }
      const path = window.location.pathname;
      const dir = path.substring(0, path.lastIndexOf('/') + 1);
      return window.location.origin + dir;
    },

    getJoinPath(slug) {
      return 'join.html?q=' + encodeURIComponent(slug);
    },

    /** Relative path — for navigation on the same site */
    getJoinUrl(slug) {
      return this.getJoinPath(slug);
    },

    /** Full URL — required for QR codes and sharing */
    getAbsoluteJoinUrl(slug) {
      return new URL(this.getJoinPath(slug), this.getSiteBaseUrl()).href;
    },

    getQueueUrl(slug) {
      return this.getAbsoluteJoinUrl(slug);
    },

    /** Relative URL — opens display on the same host (Netlify, localhost, etc.) */
    getDisplayUrl(slug) {
      return 'display.html?q=' + encodeURIComponent(slug);
    },

    /** Full URL — for sharing (uses PUBLIC_SITE_URL when set) */
    getAbsoluteDisplayUrl(slug) {
      return new URL(this.getDisplayUrl(slug), this.getSiteBaseUrl()).href;
    },

    getAdminUrl(slug) {
      return slug ? 'admin.html?q=' + encodeURIComponent(slug) : 'admin.html';
    },

    extractSlug(input) {
      var raw = (input || '').trim();
      if (!raw) return '';
      try {
        if (raw.indexOf('http') === 0 || raw.indexOf('?') >= 0 || raw.indexOf('join.html') >= 0) {
          var url = raw.indexOf('http') === 0 ? new URL(raw) : new URL(raw, window.location.href);
          return url.searchParams.get('q') || url.searchParams.get('slug') || '';
        }
      } catch (e) { /* plain slug */ }
      return raw.replace(/^\/+|\/+$/g, '');
    },

    saveLastSlug(slug) {
      if (slug) localStorage.setItem('qwick_last_slug', slug);
    },

    getLastSlug() {
      return localStorage.getItem('qwick_last_slug') || '';
    },

    getTurnsIndex() {
      try {
        var raw = localStorage.getItem('qwick_turns_index');
        return raw ? JSON.parse(raw) : [];
      } catch (e) {
        return [];
      }
    },

    saveTurnsIndex(index) {
      localStorage.setItem('qwick_turns_index', JSON.stringify(index.slice(0, 30)));
    },

    registerTurn(slug, queueName) {
      if (!slug) return;
      var index = this.getTurnsIndex().filter(function (e) { return e.slug !== slug; });
      index.unshift({
        slug: slug,
        queueName: queueName || slug,
        updatedAt: Date.now(),
      });
      this.saveTurnsIndex(index);
      this.saveLastSlug(slug);
    },

    updateTurnQueueName(slug, queueName) {
      if (!slug || !queueName) return;
      var index = this.getTurnsIndex();
      var found = false;
      index = index.map(function (e) {
        if (e.slug === slug) {
          found = true;
          return { slug: slug, queueName: queueName, updatedAt: Date.now() };
        }
        return e;
      });
      if (!found) index.unshift({ slug: slug, queueName: queueName, updatedAt: Date.now() });
      this.saveTurnsIndex(index);
    },

    getActiveTurns() {
      var self = this;
      return this.getTurnsIndex().reduce(function (list, entry) {
        var customer = self.getStoredCustomer(entry.slug);
        if (customer && self.isCustomerFromToday(customer) && customer.status !== 'done') {
          list.push({
            slug: entry.slug,
            queueName: entry.queueName || entry.slug,
            customer: customer,
          });
        }
        return list;
      }, []);
    },

    removeCompletedTurn(slug) {
      localStorage.removeItem(this.customerKey(slug));
      this.saveTurnsIndex(this.getTurnsIndex().filter(function (e) { return e.slug !== slug; }));
    },

    async refreshActiveTurnsFromServer() {
      if (!this.isConfigured() || typeof QwickDB === 'undefined') {
        return this.getActiveTurns();
      }
      var db = QwickDB.getClient();
      if (!db) return this.getActiveTurns();

      var self = this;
      var index = this.getTurnsIndex();
      var active = [];

      await Promise.all(index.map(async function (entry) {
        var stored = self.getStoredCustomer(entry.slug);
        if (!stored || !stored.id) return;

        var res = await db.from('customers').select('*').eq('id', stored.id).single();
        var fresh = res.data;
        if (!fresh) {
          self.removeCompletedTurn(entry.slug);
          return;
        }

        if (fresh.status === 'done' || !self.isCustomerFromToday(fresh)) {
          self.removeCompletedTurn(entry.slug);
          return;
        }

        self.storeCustomer(entry.slug, fresh, entry.queueName);
        active.push({
          slug: entry.slug,
          queueName: entry.queueName || entry.slug,
          customer: fresh,
        });
      }));

      active.sort(function (a, b) {
        var ta = self.getTurnsIndex().find(function (e) { return e.slug === a.slug; });
        var tb = self.getTurnsIndex().find(function (e) { return e.slug === b.slug; });
        return (tb && tb.updatedAt || 0) - (ta && ta.updatedAt || 0);
      });

      return active;
    },

    migrateTurnsIndex() {
      var index = this.getTurnsIndex();
      if (index.length) return;
      var last = this.getLastSlug();
      if (!last) return;
      var customer = this.getStoredCustomer(last);
      if (customer) {
        this.registerTurn(last, last);
      }
    },

    isConfigured() {
      const cfg = window.QWICK_CONFIG || {};
      return Boolean(cfg.SUPABASE_URL && cfg.SUPABASE_ANON_KEY);
    },

    /** Midnight UTC — matches Supabase CURRENT_DATE / daily number reset */
    getDbTodayStart() {
      var now = new Date();
      return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())).toISOString();
    },

    isCustomerFromToday(customer) {
      if (!customer || !customer.joined_at) return false;
      var joined = new Date(customer.joined_at);
      var now = new Date();
      return joined.getUTCFullYear() === now.getUTCFullYear()
        && joined.getUTCMonth() === now.getUTCMonth()
        && joined.getUTCDate() === now.getUTCDate();
    },

    showToast(message, duration) {
      duration = duration || 3000;
      if (window.QwickNotify) {
        QwickNotify.toast('info', null, message, duration);
        return;
      }
      let toast = document.getElementById('toast');
      if (!toast) {
        toast = document.createElement('div');
        toast.id = 'toast';
        toast.className = 'toast';
        toast.setAttribute('role', 'status');
        document.body.appendChild(toast);
      }
      toast.textContent = message;
      toast.classList.add('show');
      clearTimeout(toast._timer);
      toast._timer = setTimeout(function () { toast.classList.remove('show'); }, duration);
    },

    formatMinutes(minutes, lang) {
      const m = Math.max(1, Math.ceil(minutes));
      if (lang === 'ar') return '~' + m + ' ' + (m === 1 ? 'دقيقة' : 'دقائق');
      return '~' + m + ' min';
    },

    formatTime(iso, lang) {
      if (!iso) return '—';
      const d = new Date(iso);
      return d.toLocaleTimeString(lang === 'ar' ? 'ar-SA' : 'en-US', {
        hour: '2-digit', minute: '2-digit',
      });
    },

    playNotificationSound(type) {
      try {
        const ctx = new (window.AudioContext || window.webkitAudioContext)();
        const notes = type === 'called' ? [880, 1100, 880] : [660, 880];
        notes.forEach(function (freq, i) {
          const osc = ctx.createOscillator();
          const gain = ctx.createGain();
          osc.connect(gain);
          gain.connect(ctx.destination);
          osc.frequency.value = freq;
          osc.type = 'sine';
          const start = ctx.currentTime + i * 0.15;
          gain.gain.setValueAtTime(0.25, start);
          gain.gain.exponentialRampToValueAtTime(0.01, start + 0.25);
          osc.start(start);
          osc.stop(start + 0.25);
        });
      } catch (_) { /* unsupported */ }
    },

    vibrate(pattern) {
      if (navigator.vibrate) navigator.vibrate(pattern || [200, 100, 200]);
    },

    generateQR(canvas, url, options) {
      options = options || {};
      const size = options.size || 280;

      if (!canvas) return Promise.resolve(false);
      if (typeof QRCode === 'undefined') {
        console.error('[Qwick] QRCode library not loaded');
        return Promise.resolve(false);
      }

      const logoImg = new Image();
      logoImg.src = 'assets/logo.svg';

      return new Promise(function (resolve) {
        QRCode.toCanvas(canvas, url, {
          width: options.size || 280,
          margin: 2,
          color: { dark: '#263238', light: '#FFFFFF' },
          errorCorrectionLevel: 'H',
        }, function (err) {
          if (err) {
            console.error('[Qwick] QR generation failed:', err);
            resolve(false);
            return;
          }

          const ctx = canvas.getContext('2d');
          const logoSize = size * 0.22;
          const x = (size - logoSize) / 2;
          const y = (size - logoSize) / 2;

          ctx.fillStyle = '#FFFFFF';
          ctx.beginPath();
          if (ctx.roundRect) {
            ctx.roundRect(x - 4, y - 4, logoSize + 8, logoSize + 8, 8);
          } else {
            ctx.rect(x - 4, y - 4, logoSize + 8, logoSize + 8);
          }
          ctx.fill();

          logoImg.onload = function () {
            ctx.drawImage(logoImg, x, y, logoSize, logoSize);
            resolve(true);
          };
          logoImg.onerror = function () { resolve(true); };
        });
      });
    },

    copyText(text) {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        return navigator.clipboard.writeText(text);
      }
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      document.body.removeChild(ta);
      return Promise.resolve();
    },

    savePinKey(slug) { return 'qwick_pin_' + slug; },
    getStoredPin(slug) { return localStorage.getItem(this.savePinKey(slug)); },
    storePin(slug, pin) { localStorage.setItem(this.savePinKey(slug), pin); },
    clearPin(slug) { localStorage.removeItem(this.savePinKey(slug)); },

    customerKey(slug) { return 'qwick_customer_' + slug; },
    getStoredCustomer(slug) {
      try { return JSON.parse(localStorage.getItem(this.customerKey(slug))); }
      catch (e) { return null; }
    },
    storeCustomer(slug, customer, queueName) {
      localStorage.setItem(this.customerKey(slug), JSON.stringify(customer));
      if (queueName) this.updateTurnQueueName(slug, queueName);
      else if (!this.getTurnsIndex().some(function (e) { return e.slug === slug; })) {
        this.registerTurn(slug, slug);
      }
      this.saveLastSlug(slug);
    },
  };
})();
