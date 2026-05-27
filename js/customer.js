/**
 * Qwick — Customer Page Logic
 */
(function () {
  const db = () => QwickDB.getClient();
  const t = (key) => QwickI18n.t(key);
  const esc = (s) => QwickUI.escape(s);

  let slug = '';
  let queue = null;
  let customer = null;
  let subscription = null;
  let waitEstimate = { avg_minutes: 3, waiting_count: 0 };
  let lastPeopleAhead = null;
  let lastStatus = null;
  let lastQueueStatus = null;

  const app = document.getElementById('app');
  const loading = document.getElementById('loading');

  function registerCustomerPush() {
    if (!window.QwickPush || !queue || !customer) return;
    QwickPush.subscribeCustomer({
      queueId: queue.id,
      customerId: customer.id,
      queueSlug: slug,
      queueName: queue.name,
    });
  }

  function renderI18n() {
    document.querySelectorAll('[data-i18n]').forEach(function (el) {
      el.textContent = t(el.getAttribute('data-i18n'));
    });
    document.getElementById('langToggle').textContent = t('lang');
  }

  function showError(message) {
    loading.classList.add('hidden');
    app.innerHTML =
      '<div class="empty-state">' +
        '<div class="empty-icon">!</div>' +
        '<p>' + esc(message) + '</p>' +
      '</div>';
  }

  async function fetchWaitEstimate() {
    const { data } = await db().rpc('get_wait_estimate', { p_slug: slug });
    if (data) waitEstimate = data;
  }

  async function renderScanPrompt() {
    loading.classList.remove('hidden');
    QwickUtils.migrateTurnsIndex();
    var turns = await QwickUtils.refreshActiveTurnsFromServer();
    loading.classList.add('hidden');
    app.innerHTML = QwickMyTurns.joinPageHtml(turns);
    QwickMyTurns.bind(app);
    renderI18n();
  }

  function renderOtherTurnsBar() {
    var others = QwickUtils.getActiveTurns().filter(function (turn) {
      return turn.slug !== slug;
    });
    if (!others.length) return '';
    return (
      '<div class="my-turns-section my-turns-compact">' +
        '<h3 class="my-turns-title">' + esc(t('myOtherQueues')) + '</h3>' +
        '<div class="my-turns-list">' + QwickMyTurns.renderTurnsList(others) + '</div>' +
        '<button type="button" class="btn btn-outline btn-sm mt-2" data-action="scan-qr">' + esc(t('scanAnotherQueue')) + '</button>' +
      '</div>'
    );
  }

  function renderLimitReached() {
    loading.classList.add('hidden');
    app.innerHTML =
      '<div class="queue-name-banner">' + esc(queue.name) + '</div>' +
      '<div class="card card-elevated">' +
        '<div class="empty-state" style="padding:24px 16px;">' +
          '<div class="empty-icon">✓</div>' +
          '<h2 class="card-title text-center">' + esc(t('dailyLimitReachedTitle')) + '</h2>' +
          '<p class="text-muted text-center">' + esc(t('dailyLimitReached')) + '</p>' +
        '</div>' +
      '</div>' +
      renderOtherTurnsBar();
    QwickMyTurns.bind(app);
    renderI18n();
  }

  function renderSkippedView() {
    loading.classList.add('hidden');
    if (customer && lastStatus !== 'skipped') {
      QwickNotify.customerMissedTurn();
      lastStatus = 'skipped';
    }

    app.innerHTML =
      '<div class="queue-name-banner">' + esc(queue.name) + '</div>' +
      '<div class="card card-elevated">' +
        '<div class="empty-state" style="padding:24px 16px;">' +
          '<div class="empty-icon">!</div>' +
          '<h2 class="card-title text-center">' + esc(t('skippedViewTitle')) + '</h2>' +
          '<p class="text-muted text-center mb-3">' + esc(t('skippedViewDesc')) + '</p>' +
          (customer ? (
            '<div class="info-row"><span class="info-label">' + esc(t('yourTurn')) + '</span>' +
            '<span class="info-value">' + customer.number + '</span></div>' +
            '<div class="info-row mt-1"><span class="info-label">' + esc(t('status')) + '</span>' +
            '<span class="info-value"><span class="badge badge-skipped">' + esc(t('status_skipped')) + '</span></span></div>'
          ) : '') +
        '</div>' +
      '</div>' +
      renderOtherTurnsBar();

    QwickMyTurns.bind(app);
    renderI18n();
  }

  function renderJoinForm() {
    loading.classList.add('hidden');
    if (queue.limit_reached) {
      renderLimitReached();
      return;
    }
    const disabled = queue.status !== 'active';
    let statusMsg = '';
    if (queue.status === 'paused') statusMsg = '<div class="alert alert-warning">' + esc(t('queuePaused')) + '</div>';
    if (queue.status === 'closed') statusMsg = '<div class="alert alert-warning">' + esc(t('queueClosed')) + '</div>';

    app.innerHTML =
      '<div class="queue-name-banner">' + esc(queue.name) + '</div>' +
      '<div class="steps">' +
        '<div class="step active"><span class="step-num">1</span><span class="step-label">' + esc(t('step1')) + '</span></div>' +
        '<div class="step-line"></div>' +
        '<div class="step"><span class="step-num">2</span><span class="step-label">' + esc(t('step2')) + '</span></div>' +
      '</div>' +
      '<div class="card card-elevated">' +
        '<h2 class="card-title">' + esc(t('enterName')) + '</h2>' +
        statusMsg +
        '<form id="joinForm" class="form">' +
          '<div class="form-group">' +
            '<label class="form-label" for="customerName">' + esc(t('yourName')) + '</label>' +
            '<input type="text" id="customerName" class="form-input" autocomplete="name" placeholder="' + esc(t('yourName')) + '" required maxlength="50"' + (disabled ? ' disabled' : '') + '>' +
          '</div>' +
          '<div class="form-group">' +
            '<label class="form-label" for="customerPhone">' + esc(t('phoneLabel')) + '</label>' +
            '<input type="tel" id="customerPhone" class="form-input" autocomplete="tel" placeholder="' + esc(t('phonePlaceholder')) + '" maxlength="30"' + (disabled ? ' disabled' : '') + '>' +
            '<p class="portal-hint text-muted">' + esc(t('phoneHint')) + '</p>' +
          '</div>' +
          '<button type="submit" class="btn btn-primary btn-lg"' + (disabled ? ' disabled' : '') + '>' + esc(t('joinQueue')) + '</button>' +
        '</form>' +
      '</div>';

    document.getElementById('joinForm').addEventListener('submit', handleJoin);
    renderI18n();
  }

  function evaluateNotifications(peopleAhead) {
    if (!customer) return;
    var isAlmost = peopleAhead <= 3 && peopleAhead > 0;
    var isCalled = customer.status === 'called';

    if (isCalled && lastStatus !== 'called') {
      QwickNotify.customerCalled(customer.number);
    } else if (customer.status === 'skipped' && lastStatus !== 'skipped') {
      QwickNotify.customerMissedTurn();
    } else if (isAlmost && lastPeopleAhead !== null && lastPeopleAhead !== peopleAhead && !isCalled) {
      QwickNotify.customerAlmostTurn(peopleAhead);
    } else if (lastPeopleAhead !== null && peopleAhead < lastPeopleAhead && !isCalled && !isAlmost) {
      QwickNotify.customerPositionAdvanced(peopleAhead);
    }

    if (queue && lastQueueStatus && queue.status !== lastQueueStatus) {
      QwickNotify.customerQueueStatus(queue.status, lastQueueStatus);
    }

    lastQueueStatus = queue ? queue.status : lastQueueStatus;
    lastPeopleAhead = peopleAhead;
    lastStatus = customer.status;
  }

  async function countPeopleAhead() {
    const { data } = await db()
      .from('customers')
      .select('number')
      .eq('queue_id', queue.id)
      .gte('joined_at', QwickUtils.getDbTodayStart())
      .eq('status', 'waiting');
    if (!data || !customer) return 0;
    return data.filter(function (c) { return c.number < customer.number; }).length;
  }

  async function renderWaitingView() {
    loading.classList.add('hidden');
    await fetchQueueState();
    await fetchWaitEstimate();

    const peopleAhead = await countPeopleAhead();
    const avgMin = waitEstimate.avg_minutes || window.QWICK_CONFIG.AVG_WAIT_PER_PERSON_MINUTES || 3;
    const estWait = peopleAhead * avgMin;
    const isAlmost = peopleAhead <= 3 && peopleAhead > 0;
    const isCalled = customer.status === 'called';
    const totalWaiting = waitEstimate.waiting_count || peopleAhead + 1;
    const progress = QwickUI.progressPercent(peopleAhead + 1, totalWaiting);

    evaluateNotifications(peopleAhead);

    let alertHtml = '';
    if (isCalled) alertHtml = '<div class="alert alert-success alert-glow">' + esc(t('called')) + ' — ' + esc(t('pleaseProceed')) + '</div>';
    else if (isAlmost) alertHtml = '<div class="alert alert-warning alert-glow">' + esc(t('almostYourTurn')) + '</div>';

    app.innerHTML =
      '<div class="queue-name-banner">' + esc(queue.name) + '<span class="live-badge">' + esc(t('live')) + '</span></div>' +
      '<div class="steps">' +
        '<div class="step done"><span class="step-num">✓</span></div>' +
        '<div class="step-line active"></div>' +
        '<div class="step active"><span class="step-num">2</span><span class="step-label">' + esc(t('step2')) + '</span></div>' +
      '</div>' +
      alertHtml +
      '<div class="card card-elevated number-display">' +
        '<div class="label">' + esc(t('yourTurn')) + '</div>' +
        '<div class="number-wrap"><div class="number' + (isAlmost ? ' alert' : '') + (isCalled ? ' called' : '') + '">' + customer.number + '</div></div>' +
      '</div>' +
      '<div class="card mt-2">' +
        '<div class="progress-header"><span>' + esc(t('progress')) + '</span><span>' + progress + '%</span></div>' +
        '<div class="progress-bar"><div class="progress-fill" style="width:' + progress + '%"></div></div>' +
        '<div class="info-row"><span class="info-label">' + esc(t('peopleAhead')) + '</span><span class="info-value">' + peopleAhead + '</span></div>' +
        '<div class="info-row"><span class="info-label">' + esc(t('estimatedWait')) + '</span><span class="info-value">' + (isCalled ? '—' : esc(QwickUtils.formatMinutes(estWait, QwickI18n.getLang()))) + '</span></div>' +
        '<div class="info-row"><span class="info-label">' + esc(t('joinedAt')) + '</span><span class="info-value">' + esc(QwickUtils.formatTime(customer.joined_at, QwickI18n.getLang())) + '</span></div>' +
        '<div class="info-row"><span class="info-label">' + esc(t('status')) + '</span><span class="info-value"><span class="badge badge-' + customer.status + '">' + esc(t('status_' + customer.status)) + '</span></span></div>' +
      '</div>' +
      renderOtherTurnsBar();

    QwickMyTurns.bind(app);
    renderI18n();
  }

  async function fetchQueueState() {
    const { data } = await db().rpc('get_queue_by_slug', { p_slug: slug });
    if (data) {
      queue = data;
      if (!lastQueueStatus) lastQueueStatus = data.status;
    }
  }

  async function handleJoin(e) {
    e.preventDefault();
    const name = document.getElementById('customerName').value.trim();
    if (!name) { QwickUtils.showToast(t('nameRequired')); return; }
    const phoneRawEl = document.getElementById('customerPhone');
    const phoneRaw = phoneRawEl ? phoneRawEl.value.trim() : '';
    const phone = phoneRaw.replace(/\s+/g, '');
    if (phone && !/^\+?\d{8,15}$/.test(phone) && !/^0\d{8,14}$/.test(phone)) {
      QwickUtils.showToast(t('phoneInvalid'));
      return;
    }

    const btn = e.target.querySelector('button[type="submit"]');
    QwickUI.setButtonLoading(btn, true);

    try {
      const { data, error } = await db().rpc('join_queue', { p_slug: slug, p_name: name, p_phone: phone || null });
      if (error) throw error;
      customer = data;
      QwickUtils.storeCustomer(slug, customer, queue.name);
      registerCustomerPush();
      lastStatus = customer.status;
      lastQueueStatus = queue.status;
      QwickNotify.customerJoined(customer.number);
      await renderWaitingView();
      subscribeRealtime();
    } catch (err) {
      QwickUI.setButtonLoading(btn, false);
      const msg = (err && err.message) || '';
      if (msg.includes('DAILY_LIMIT_REACHED')) {
        queue.limit_reached = true;
        renderLimitReached();
        return;
      }
      QwickUtils.showToast(msg.includes('QUEUE_NOT_ACTIVE') ? t('queuePaused') : t('error'));
    }
  }

  function subscribeRealtime() {
    if (subscription || !queue) return;

    subscription = db()
      .channel('customer-' + queue.id)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'queues', filter: 'id=eq.' + queue.id },
        function () { fetchQueueState().then(renderWaitingView); })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'customers', filter: 'queue_id=eq.' + queue.id },
        function () {
          db().from('customers').select('*').eq('id', customer.id).single().then(function (res) {
            if (!res.data) return;
            customer = res.data;
            if (customer.status === 'done') {
              QwickUtils.removeCompletedTurn(slug);
              QwickUtils.showToast(t('turnCompleted'));
              renderScanPrompt();
              return;
            }
            if (customer.status === 'skipped') {
              QwickUtils.storeCustomer(slug, customer, queue.name);
              renderSkippedView();
              return;
            }
            QwickUtils.storeCustomer(slug, customer, queue.name);
            renderWaitingView();
          });
        })
      .subscribe(function (status) { QwickUI.onChannelStatus(status); });

    QwickUI.initConnectionMonitor();
  }

  async function init() {
    QwickNotify.init({ role: 'customer' });
    if (!QwickUtils.isConfigured()) { showError(t('configMissing')); return; }

    slug = QwickUtils.getSlug();
    if (!slug) {
      renderScanPrompt();
      return;
    }

    QwickUtils.registerTurn(slug);

    try {
      const { data, error } = await db().rpc('get_queue_by_slug', { p_slug: slug });
      if (error || !data) { showError(t('queueNotFound')); return; }
      queue = data;

      const stored = QwickUtils.getStoredCustomer(slug);
      if (stored) {
        const { data: fresh } = await db().from('customers').select('*').eq('id', stored.id).single();
        if (fresh && QwickUtils.isCustomerFromToday(fresh) && fresh.status !== 'done') {
          customer = fresh;
          QwickUtils.storeCustomer(slug, fresh, queue.name);
          registerCustomerPush();
          lastStatus = fresh.status;
          if (fresh.status === 'skipped') {
            await renderSkippedView();
          } else {
            await renderWaitingView();
          }
          subscribeRealtime();
          return;
        }
        if (fresh && fresh.status === 'done') {
          QwickUtils.removeCompletedTurn(slug);
          QwickUtils.showToast(t('turnCompleted'));
        }
      }
      QwickUtils.updateTurnQueueName(slug, queue.name);
      if (queue.limit_reached) renderLimitReached();
      else renderJoinForm();
    } catch (e) {
      showError(t('error'));
    }
  }

  document.getElementById('langToggle').addEventListener('click', function () {
    QwickI18n.toggle();
    if (customer) {
      if (customer.status === 'skipped') renderSkippedView();
      else renderWaitingView();
    }
    else if (queue) {
      if (queue.limit_reached) renderLimitReached();
      else renderJoinForm();
    }
    else if (!slug) renderScanPrompt();
  });

  init();
})();
