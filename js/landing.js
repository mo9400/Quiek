/**
 * Qwick — Landing Page
 */
(function () {
  function t(key) { return QwickI18n.t(key); }

  function renderI18n() {
    document.querySelectorAll('[data-i18n]').forEach(function (el) {
      el.textContent = t(el.getAttribute('data-i18n'));
    });
    document.getElementById('langToggle').textContent = t('lang');
  }

  async function renderCustomerPortal() {
    QwickUtils.migrateTurnsIndex();
    var portal = document.getElementById('customerPortal');
    portal.innerHTML = '<div class="spinner portal-spinner"></div>';

    var turns = QwickUtils.isConfigured()
      ? await QwickUtils.refreshActiveTurnsFromServer()
      : QwickUtils.getActiveTurns();

    portal.innerHTML = QwickMyTurns.customerPortalHtml(turns);
    QwickMyTurns.bind(portal);
  }

  var params = new URLSearchParams(window.location.search);
  var directSlug = params.get('q') || params.get('slug');
  if (directSlug) {
    window.location.replace(QwickUtils.getJoinUrl(directSlug));
  } else {
    document.getElementById('langToggle').addEventListener('click', function () {
      QwickI18n.toggle();
      renderI18n();
      renderCustomerPortal();
    });

    renderI18n();
    renderCustomerPortal();
  }
})();
