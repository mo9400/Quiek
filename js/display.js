/**
 * Qwick — Public Display Screen Logic
 */
(function () {
  const db = () => QwickDB.getClient();
  const t = (key) => QwickI18n.t(key);
  const esc = (s) => QwickUI.escape(s);

  let slug = '';
  let queue = null;
  let subscription = null;
  let lastNumber = null;
  let clockTimer = null;

  const app = document.getElementById('app');

  function renderI18n() {
    document.querySelectorAll('[data-i18n]').forEach(function (el) {
      el.textContent = t(el.getAttribute('data-i18n'));
    });
    document.getElementById('langToggle').textContent = t('lang');
  }

  function updateClock() {
    var el = document.getElementById('displayClock');
    if (!el) return;
    el.textContent = new Date().toLocaleTimeString(QwickI18n.getLang() === 'ar' ? 'ar-SA' : 'en-US', {
      hour: '2-digit', minute: '2-digit', second: '2-digit',
    });
  }

  async function fetchData() {
    const { data: queueData } = await db().rpc('get_queue_by_slug', { p_slug: slug });
    if (!queueData) return null;
    queue = queueData;

    const { data: customers } = await db().from('customers').select('*')
      .eq('queue_id', queue.id)
      .gte('joined_at', QwickUtils.getDbTodayStart())
      .in('status', ['called', 'waiting']).order('number', { ascending: true });
    return customers || [];
  }

  function render(customers) {
    const called = customers.find(function (c) { return c.status === 'called'; });
    const upNext = customers.filter(function (c) { return c.status === 'waiting'; }).slice(0, 5);
    const paused = queue.status === 'paused';
    const numberUpdated = called && called.number !== lastNumber;

    if (numberUpdated) {
      lastNumber = called.number;
      QwickUtils.playNotificationSound('called');
    }

    document.getElementById('queueNameDisplay').textContent = queue.name;

    app.innerHTML =
      '<div class="display-clock" id="displayClock"></div>' +
      (paused ? '<div class="display-overlay">' + esc(t('pausedOverlay')) + '</div>' : '') +
      '<div class="display-current">' +
        '<div class="label">' + esc(t('nowServing')) + '</div>' +
        '<div class="number' + (numberUpdated ? ' updated' : '') + '">' + (called ? called.number : '—') + '</div>' +
        '<div class="name">' + (called ? esc(called.name) : esc(t('noOne'))) + '</div>' +
      '</div>' +
      '<div class="display-upnext">' +
        '<div class="label">' + esc(t('upNext')) + '</div>' +
        '<div class="upnext-list">' +
          (upNext.length ? upNext.map(function (c) {
            return '<div class="upnext-item"><div class="num">' + c.number + '</div><div class="nm">' + esc(c.name) + '</div></div>';
          }).join('') : '<div class="upnext-item"><div class="num">—</div></div>') +
        '</div></div>';

    updateClock();
    renderI18n();
  }

  const debouncedRender = QwickUI.debounce(function () {
    fetchData().then(function (customers) { if (customers) render(customers); });
  }, 200);

  function subscribeRealtime() {
    if (subscription || !queue) return;
    subscription = db().channel('display-' + queue.id)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'customers', filter: 'queue_id=eq.' + queue.id }, debouncedRender)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'queues', filter: 'id=eq.' + queue.id }, debouncedRender)
      .subscribe(function (status) { QwickUI.onChannelStatus(status); });
    QwickUI.initConnectionMonitor();
  }

  async function init() {
    if (!QwickUtils.isConfigured()) {
      app.innerHTML = '<p class="display-error">' + esc(t('configMissing')) + '</p>';
      return;
    }

    slug = QwickUtils.getSlug();
    if (!slug) { window.location.href = 'index.html'; return; }

    const customers = await fetchData();
    if (!queue) { app.innerHTML = '<p class="display-error">' + esc(t('queueNotFound')) + '</p>'; return; }

    render(customers);
    subscribeRealtime();

    if (clockTimer) clearInterval(clockTimer);
    clockTimer = setInterval(updateClock, 1000);
  }

  document.getElementById('fullscreenBtn').addEventListener('click', function () {
    if (!document.fullscreenElement) document.documentElement.requestFullscreen();
    else document.exitFullscreen();
  });

  document.addEventListener('fullscreenchange', function () {
    document.querySelector('.display-header').classList.toggle('hidden-fs', !!document.fullscreenElement);
  });

  document.getElementById('langToggle').addEventListener('click', function () {
    QwickI18n.toggle();
    fetchData().then(function (c) { if (c) render(c); });
  });

  init();
})();
