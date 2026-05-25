/**
 * Qwick — Shared UI Helpers
 */
(function () {
  var connectionInit = false;

  window.QwickUI = {
    escape(str) {
      const d = document.createElement('div');
      d.textContent = str == null ? '' : String(str);
      return d.innerHTML;
    },

    debounce(fn, ms) {
      let timer;
      return function () {
        const args = arguments;
        const ctx = this;
        clearTimeout(timer);
        timer = setTimeout(function () { fn.apply(ctx, args); }, ms);
      };
    },

    setButtonLoading(btn, loading) {
      if (!btn) return;
      if (loading) {
        btn.dataset.originalText = btn.textContent;
        btn.disabled = true;
        btn.classList.add('is-loading');
      } else {
        btn.disabled = false;
        btn.classList.remove('is-loading');
        if (btn.dataset.originalText) btn.textContent = btn.dataset.originalText;
      }
    },

    confirm(message) {
      return new Promise(function (resolve) {
        var overlay = document.createElement('div');
        overlay.className = 'modal-overlay';
        overlay.innerHTML =
          '<div class="modal">' +
            '<p class="modal-message">' + QwickUI.escape(message) + '</p>' +
            '<div class="modal-actions">' +
              '<button type="button" class="btn btn-secondary" data-action="cancel">' + QwickI18n.t('cancel') + '</button>' +
              '<button type="button" class="btn btn-accent" data-action="confirm">' + QwickI18n.t('confirm') + '</button>' +
            '</div>' +
          '</div>';

        document.body.appendChild(overlay);
        requestAnimationFrame(function () { overlay.classList.add('show'); });

        function close(result) {
          overlay.classList.remove('show');
          setTimeout(function () { overlay.remove(); }, 200);
          resolve(result);
        }

        overlay.querySelector('[data-action="cancel"]').addEventListener('click', function () { close(false); });
        overlay.querySelector('[data-action="confirm"]').addEventListener('click', function () { close(true); });
        overlay.addEventListener('click', function (e) { if (e.target === overlay) close(false); });
      });
    },

    showConnectionStatus(online) {
      var bar = document.getElementById('connectionBar');
      if (!bar) {
        bar = document.createElement('div');
        bar.id = 'connectionBar';
        bar.className = 'connection-bar';
        document.body.prepend(bar);
      }
      bar.textContent = online ? '' : QwickI18n.t('offline');
      bar.classList.toggle('show', !online);
    },

    initConnectionMonitor() {
      if (connectionInit) return;
      connectionInit = true;
      window.addEventListener('online', function () { QwickUI.showConnectionStatus(true); });
      window.addEventListener('offline', function () { QwickUI.showConnectionStatus(false); });
    },

    onChannelStatus(status) {
      QwickUI.showConnectionStatus(status === 'SUBSCRIBED');
    },

    progressPercent(position, totalWaiting) {
      if (!totalWaiting || totalWaiting <= 0) return 100;
      var ahead = position - 1;
      return Math.max(5, Math.min(100, Math.round(((totalWaiting - ahead) / totalWaiting) * 100)));
    },
  };
})();
