/**
 * Qwick — Customer active queues list + scan button
 */
(function () {
  function t(key) { return QwickI18n.t(key); }
  function esc(s) { return QwickUI.escape(s); }

  function renderTurnsList(activeTurns) {
    return activeTurns.map(function (turn) {
      var statusKey = 'status_' + turn.customer.status;
      return (
        '<button type="button" class="my-turn-item" data-slug="' + esc(turn.slug) + '">' +
          '<span class="my-turn-name">' + esc(turn.queueName) + '</span>' +
          '<span class="my-turn-meta">' +
            esc(t('queueTurnNumber').replace('{n}', String(turn.customer.number))) +
            ' · <span class="badge badge-' + esc(turn.customer.status) + '">' + esc(t(statusKey)) + '</span>' +
          '</span>' +
        '</button>'
      );
    }).join('');
  }

  function renderTurnsSection(activeTurns, titleKey) {
    if (!activeTurns.length) return '';
    return (
      '<div class="my-turns-section">' +
        '<h3 class="my-turns-title">' + esc(t(titleKey || 'myActiveQueues')) + '</h3>' +
        '<div class="my-turns-list">' + renderTurnsList(activeTurns) + '</div>' +
      '</div>'
    );
  }

  window.QwickMyTurns = {
    renderTurnsSection: renderTurnsSection,
    renderTurnsList: renderTurnsList,

    bind(root) {
      if (!root) return;
      root.querySelectorAll('.my-turn-item[data-slug]').forEach(function (btn) {
        btn.addEventListener('click', function () {
          var slug = btn.getAttribute('data-slug');
          if (slug) window.location.href = QwickUtils.getJoinUrl(slug);
        });
      });
      var scanBtn = root.querySelector('[data-action="scan-qr"]');
      if (scanBtn) {
        scanBtn.addEventListener('click', function () {
          QwickQRScanner.open();
        });
      }
    },

    customerPortalHtml(activeTurns) {
      return (
        '<div class="portal-scan-only">' +
          '<button type="button" class="btn btn-primary btn-lg" data-action="scan-qr">' + esc(t('scanQrBtn')) + '</button>' +
          '<p class="portal-hint">' + esc(t('landingScanOnly')) + '</p>' +
          renderTurnsSection(activeTurns) +
        '</div>'
      );
    },

    joinPageHtml(activeTurns) {
      return (
        '<div class="card card-elevated text-center">' +
          '<h2 class="card-title">' + esc(t('joinScanRequired')) + '</h2>' +
          '<button type="button" class="btn btn-primary btn-lg mb-2" data-action="scan-qr">' + esc(t('scanQrBtn')) + '</button>' +
          '<p class="portal-hint mb-3">' + esc(t('landingScanOnly')) + '</p>' +
          renderTurnsSection(activeTurns) +
          '<a href="index.html" class="btn btn-outline mt-2">' + esc(t('landingHome')) + '</a>' +
        '</div>'
      );
    },
  };
})();
