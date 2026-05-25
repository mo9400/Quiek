/**
 * Qwick — Professional Notification System
 */
(function () {
  var audioCtx = null;
  var titleFlashTimer = null;
  var originalTitle = document.title;
  var seenEvents = {};

  var ICONS = { success: '✓', warning: '!', error: '✕', info: 'i', called: '🔔' };

  var SOUNDS = {
    join: [523, 659],
    almost: [660, 784, 660],
    called: [880, 1100, 880, 1100],
    newCustomer: [440, 554, 659],
    action: [523, 659],
    warning: [392, 392],
    success: [523, 784],
  };

  function t(key) { return QwickI18n.t(key); }

  function ensureContainers() {
    if (!document.getElementById('notifyStack')) {
      var stack = document.createElement('div');
      stack.id = 'notifyStack';
      stack.className = 'notify-stack';
      stack.setAttribute('aria-live', 'polite');
      document.body.appendChild(stack);
    }
    if (!document.getElementById('notifyBanner')) {
      var banner = document.createElement('div');
      banner.id = 'notifyBanner';
      banner.className = 'notify-banner';
      banner.hidden = true;
      document.body.appendChild(banner);
    }
  }

  function getAudioContext() {
    if (!audioCtx) {
      try { audioCtx = new (window.AudioContext || window.webkitAudioContext)(); } catch (e) { /* */ }
    }
    if (audioCtx && audioCtx.state === 'suspended') audioCtx.resume();
    return audioCtx;
  }

  function playSound(name) {
    if (!name || !SOUNDS[name]) return;
    var notes = SOUNDS[name];
    var ctx = getAudioContext();
    if (!ctx) return;
    notes.forEach(function (freq, i) {
      var osc = ctx.createOscillator();
      var gain = ctx.createGain();
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.frequency.value = freq;
      osc.type = name === 'called' ? 'square' : 'sine';
      var start = ctx.currentTime + i * 0.12;
      gain.gain.setValueAtTime(0.22, start);
      gain.gain.exponentialRampToValueAtTime(0.001, start + 0.28);
      osc.start(start);
      osc.stop(start + 0.28);
    });
  }

  function vibrate(pattern) {
    if (navigator.vibrate) navigator.vibrate(pattern);
  }

  function flashTitle(alertTitle, duration) {
    duration = duration || 8000;
    clearInterval(titleFlashTimer);
    var show = true;
    var elapsed = 0;
    titleFlashTimer = setInterval(function () {
      document.title = show ? alertTitle : originalTitle;
      show = !show;
      elapsed += 600;
      if (elapsed >= duration) {
        clearInterval(titleFlashTimer);
        document.title = originalTitle;
      }
    }, 600);
  }

  window.QwickNotify = {
    role: 'customer',

    init(opts) {
      opts = opts || {};
      this.role = opts.role || 'customer';
      originalTitle = document.title;
      ensureContainers();
      if (opts.requestPermission !== false) this.showPermissionPrompt();
    },

    showPermissionPrompt() {
      if (typeof Notification === 'undefined' || Notification.permission !== 'default') return;
      if (document.getElementById('notifyPermission')) return;

      var el = document.createElement('div');
      el.id = 'notifyPermission';
      el.className = 'notify-permission';
      el.innerHTML =
        '<div class="notify-permission-inner">' +
          '<span class="notify-permission-icon">🔔</span>' +
          '<div class="notify-permission-text">' +
            '<strong>' + QwickUI.escape(t('notifyEnableTitle')) + '</strong>' +
            '<span>' + QwickUI.escape(t('notifyEnableDesc')) + '</span>' +
          '</div>' +
          '<button type="button" class="btn btn-sm btn-primary" id="notifyPermBtn">' + QwickUI.escape(t('notifyEnableBtn')) + '</button>' +
          '<button type="button" class="btn btn-sm btn-secondary notify-perm-dismiss" id="notifyPermDismiss">×</button>' +
        '</div>';
      document.body.appendChild(el);
      requestAnimationFrame(function () { el.classList.add('show'); });

      document.getElementById('notifyPermBtn').addEventListener('click', function () {
        QwickNotify.requestPermission().then(function () { el.remove(); });
      });
      document.getElementById('notifyPermDismiss').addEventListener('click', function () { el.remove(); });
    },

    requestPermission() {
      if (typeof Notification === 'undefined') return Promise.resolve(false);
      if (Notification.permission === 'granted') return Promise.resolve(true);
      if (Notification.permission === 'denied') return Promise.resolve(false);
      return Notification.requestPermission().then(function (p) { return p === 'granted'; });
    },

    browserNotify(title, body, tag) {
      if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return;
      try {
        var n = new Notification(title, {
          body: body, tag: tag || 'qwick',
          icon: 'assets/logo.svg', badge: 'assets/favicon.svg', renotify: true,
        });
        n.onclick = function () { window.focus(); n.close(); };
        setTimeout(function () { n.close(); }, 8000);
      } catch (e) { /* */ }
    },

    toast(type, title, message, duration) {
      ensureContainers();
      if (duration == null) duration = 4500;
      var stack = document.getElementById('notifyStack');
      var el = document.createElement('div');
      el.className = 'notify-toast notify-' + (type || 'info');
      el.innerHTML =
        '<span class="notify-toast-icon">' + (ICONS[type] || ICONS.info) + '</span>' +
        '<div class="notify-toast-body">' +
          (title ? '<strong>' + QwickUI.escape(title) + '</strong>' : '') +
          (message ? '<span>' + QwickUI.escape(message) + '</span>' : '') +
        '</div>' +
        '<button type="button" class="notify-toast-close" aria-label="Close">×</button>';
      stack.appendChild(el);
      requestAnimationFrame(function () { el.classList.add('show'); });

      function dismiss() {
        el.classList.remove('show');
        setTimeout(function () { el.remove(); }, 300);
      }
      el.querySelector('.notify-toast-close').addEventListener('click', dismiss);
      if (duration > 0) setTimeout(dismiss, duration);
    },

    banner(type, message, dismissible) {
      ensureContainers();
      var el = document.getElementById('notifyBanner');
      el.className = 'notify-banner notify-banner-' + (type || 'info') + ' show';
      el.hidden = false;
      el.innerHTML =
        '<span class="notify-banner-icon">' + (ICONS[type] || ICONS.info) + '</span>' +
        '<span class="notify-banner-text">' + QwickUI.escape(message) + '</span>' +
        (dismissible !== false ? '<button type="button" class="notify-banner-close">×</button>' : '');
      if (dismissible !== false) {
        el.querySelector('.notify-banner-close').addEventListener('click', function () {
          el.classList.remove('show');
          el.hidden = true;
        });
      }
    },

    hideBanner() {
      var el = document.getElementById('notifyBanner');
      if (el) { el.classList.remove('show'); el.hidden = true; }
    },

    overlay(type, title, message) {
      var existing = document.getElementById('notifyOverlay');
      if (existing) existing.remove();

      var el = document.createElement('div');
      el.id = 'notifyOverlay';
      el.className = 'notify-overlay notify-overlay-' + (type || 'called');
      el.innerHTML =
        '<div class="notify-overlay-card">' +
          '<div class="notify-overlay-pulse"></div>' +
          '<div class="notify-overlay-icon">' + (type === 'called' ? '🔔' : '!') + '</div>' +
          '<h2 class="notify-overlay-title">' + QwickUI.escape(title) + '</h2>' +
          '<p class="notify-overlay-msg">' + QwickUI.escape(message) + '</p>' +
          (type === 'called' ? '<button type="button" class="btn btn-primary btn-lg" id="overlayDismiss">' + QwickUI.escape(t('notifyGotIt')) + '</button>' : '') +
        '</div>';
      document.body.appendChild(el);
      requestAnimationFrame(function () { el.classList.add('show'); });

      var btn = document.getElementById('overlayDismiss');
      if (btn) btn.addEventListener('click', function () {
        el.classList.remove('show');
        setTimeout(function () { el.remove(); }, 300);
      });
    },

    once(id, cooldownMs) {
      cooldownMs = cooldownMs || 5000;
      var now = Date.now();
      if (seenEvents[id] && now - seenEvents[id] < cooldownMs) return false;
      seenEvents[id] = now;
      return true;
    },

    push(opts) {
      opts = opts || {};
      if (opts.id && !this.once(opts.id, opts.cooldown)) return;
      if (opts.sound) playSound(opts.sound);
      if (opts.vibrate) vibrate(opts.vibrate);
      if (opts.toast !== false && (opts.title || opts.message)) {
        this.toast(opts.type || 'info', opts.title, opts.message, opts.duration);
      }
      if (opts.banner) this.banner(opts.type, opts.banner, opts.bannerDismissible);
      if (opts.browser && opts.title) this.browserNotify(opts.title, opts.message || '', opts.id);
      if (opts.overlay) this.overlay(opts.type, opts.title, opts.message);
      if (opts.flashTitle) flashTitle(opts.flashTitle, opts.flashDuration);
    },

    customerJoined(number) {
      this.push({
        id: 'joined', type: 'success', sound: 'join', vibrate: [80],
        title: t('notifyJoinedTitle'),
        message: t('notifyJoinedBody').replace('{n}', number),
      });
      this.browserNotify(t('notifyJoinedTitle'), t('notifyJoinedBody').replace('{n}', number), 'joined');
    },

    customerAlmostTurn(ahead) {
      this.push({
        id: 'almost-' + ahead, type: 'warning', sound: 'almost', vibrate: [120, 60, 120],
        title: t('almostYourTurn'),
        message: t('notifyAlmostBody').replace('{n}', ahead),
        cooldown: 15000,
      });
      this.browserNotify(t('almostYourTurn'), t('notifyAlmostBody').replace('{n}', ahead), 'almost');
    },

    customerCalled(number) {
      var title = t('called');
      var msg = t('notifyCalledBody').replace('{n}', number);
      this.push({
        id: 'called', type: 'called', sound: 'called',
        vibrate: [300, 100, 300, 100, 300],
        title: title, message: msg, overlay: true,
        flashTitle: '🔔 ' + title, flashDuration: 15000, duration: 0,
      });
      this.banner('success', title + ' — ' + msg, false);
      this.browserNotify(title, msg, 'called');
    },

    customerPositionAdvanced(ahead) {
      if (ahead <= 0) return;
      this.push({
        id: 'adv-' + ahead, type: 'info',
        title: t('notifyAdvancedTitle'),
        message: t('notifyAdvancedBody').replace('{n}', ahead),
        sound: null, cooldown: 12000,
      });
    },

    customerQueueStatus(status, prevStatus) {
      if (status === prevStatus) return;
      if (status === 'paused') {
        this.push({
          id: 'q-paused', type: 'warning', sound: 'warning',
          title: t('queuePaused'), message: t('notifyQueuePausedBody'),
          banner: t('queuePaused') + ' — ' + t('notifyQueuePausedBody'),
          bannerDismissible: false,
        });
      } else if (status === 'closed') {
        this.push({
          id: 'q-closed', type: 'error', sound: 'warning',
          title: t('queueClosed'), message: t('notifyQueueClosedBody'),
          banner: t('queueClosed'), bannerDismissible: false,
        });
      } else if (status === 'active') {
        this.hideBanner();
        this.push({
          id: 'q-active', type: 'success', sound: 'success',
          title: t('notifyQueueResumed'), message: t('notifyQueueResumedBody'),
        });
      }
    },

    customerMissedTurn() {
      this.push({
        id: 'missed', type: 'error', sound: 'warning',
        title: t('notifyMissedTitle'), message: t('notifyMissedBody'),
      });
      this.browserNotify(t('notifyMissedTitle'), t('notifyMissedBody'), 'missed');
    },

    adminNewCustomer(name, number, waitingTotal) {
      this.push({
        id: 'new-' + number, type: 'info', sound: 'newCustomer', vibrate: [100, 50, 100],
        title: t('notifyNewCustomerTitle'),
        message: t('notifyNewCustomerBody').replace('{name}', name).replace('{n}', number).replace('{total}', waitingTotal),
        flashTitle: '👤 ' + t('notifyNewCustomerTitle'), flashDuration: 5000,
      });
      this.browserNotify(t('notifyNewCustomerTitle'),
        t('notifyNewCustomerBody').replace('{name}', name).replace('{n}', number).replace('{total}', waitingTotal),
        'new-' + number);
    },

    adminNextCalled(name, number) {
      this.push({
        id: 'next-' + number, type: 'success', sound: 'action',
        title: t('notifyNextTitle'),
        message: t('notifyNextBody').replace('{name}', name).replace('{n}', number),
      });
    },

    adminSkipped(name, number) {
      this.push({
        id: 'skip-' + number, type: 'warning', sound: 'warning',
        title: t('notifySkipTitle'),
        message: t('notifySkipBody').replace('{name}', name).replace('{n}', number),
      });
    },

    adminRecalled(name, number) {
      this.push({
        id: 'recall-' + number, type: 'info', sound: 'action',
        title: t('notifyRecallTitle'),
        message: t('notifyRecallBody').replace('{name}', name).replace('{n}', number),
      });
    },

    adminQueueStatus(status) {
      this.push({
        id: 'admin-q-' + status,
        type: status === 'active' ? 'success' : 'warning', sound: 'action',
        title: t('status_' + status),
        message: t('notifyAdminStatusBody').replace('{status}', t('status_' + status)),
      });
    },

    adminNoWaiting() {
      this.toast('info', t('noWaiting'), t('notifyNoWaitingBody'), 3000);
    },
  };
})();
