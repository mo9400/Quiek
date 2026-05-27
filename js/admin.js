/**
 * Qwick — Admin Panel Logic (account-based auth)
 */
(function () {
  const db = () => QwickDB.getClient();
  const t = (key) => QwickI18n.t(key);
  const esc = (s) => QwickUI.escape(s);

  let slug = '';
  let queue = null;
  let user = null;
  let myQueues = [];
  let authMode = 'login';
  let customers = [];
  let skippedCustomers = [];
  let queueLogs = [];
  let subscription = null;
  let dashboardReady = false;
  let lastWaitingSnapshot = [];
  let lastQueueStatus = null;
  let waitingSnapshotReady = false;

  const app = document.getElementById('app');
  const loading = document.getElementById('loading');

  function normalizeWaPhone(phone) {
    // wa.me requires digits only (country code + number), no leading '+'
    return String(phone || '').replace(/[^\d+]/g, '').replace(/^\+/, '');
  }

  function buildWaMeLink(phone, message) {
    var p = normalizeWaPhone(phone);
    if (!p) return '';
    return 'https://wa.me/' + encodeURIComponent(p) + '?text=' + encodeURIComponent(message || '');
  }

  function registerAdminPush() {
    if (!window.QwickPush || !queue) return;
    QwickPush.subscribeAdmin({
      queueId: queue.id,
      queueSlug: slug,
      queueName: queue.name,
    });
  }

  function dispatchPushFromAdmin(eventType, data) {
    if (!window.QwickPush || !queue) return;
    QwickPush.dispatchFromAdmin({
      queueId: queue.id,
      queueSlug: slug,
      queueName: queue.name,
      eventType: eventType,
      customer: data && data.customer ? data.customer : null,
      status: data && data.status ? data.status : queue.status,
    });
  }

  const refreshDashboard = QwickUI.debounce(function () {
    if (queue) updateDashboard();
  }, 350);

  function renderI18n() {
    document.querySelectorAll('[data-i18n]').forEach(function (el) {
      el.textContent = t(el.getAttribute('data-i18n'));
    });
    document.getElementById('langToggle').textContent = t('lang');
  }

  function authErrorMessage(err) {
    const msg = (err && err.message) || '';
    if (msg.includes('Invalid login credentials')) return t('authInvalidCredentials');
    if (msg.includes('User already registered')) return t('authUserExists');
    if (msg.includes('Password should be at least')) return t('authWeakPassword');
    if (msg.includes('Unable to validate email')) return t('authInvalidEmail');
    if (msg.includes('NOT_AUTHENTICATED') || msg.includes('UNAUTHORIZED')) return t('authUnauthorized');
    return t('error');
  }

  function renderAuthForm(mode) {
    authMode = mode || 'login';
    loading.classList.add('hidden');
    dashboardReady = false;
    document.getElementById('logoutBtn').classList.add('hidden');

    app.innerHTML =
      '<div class="card card-elevated auth-card">' +
        '<h2 class="card-title text-center">' + esc(t('adminPanel')) + '</h2>' +
        '<p class="text-muted text-center mb-3">' + esc(t('authSubtitle')) + '</p>' +
        '<div class="auth-tabs">' +
          '<button type="button" class="auth-tab' + (authMode === 'login' ? ' active' : '') + '" data-mode="login">' + esc(t('authLogin')) + '</button>' +
          '<button type="button" class="auth-tab' + (authMode === 'register' ? ' active' : '') + '" data-mode="register">' + esc(t('authRegister')) + '</button>' +
        '</div>' +
        '<form id="authForm">' +
          (authMode === 'register'
            ? '<div class="form-group"><label class="form-label">' + esc(t('authFullName')) + '</label>' +
              '<input type="text" id="authName" class="form-input" maxlength="100" autocomplete="name"></div>'
            : '') +
          '<div class="form-group"><label class="form-label">' + esc(t('authEmail')) + '</label>' +
            '<input type="email" id="authEmail" class="form-input" required autocomplete="email" autofocus></div>' +
          '<div class="form-group"><label class="form-label">' + esc(t('authPassword')) + '</label>' +
            '<input type="password" id="authPassword" class="form-input" required minlength="6" autocomplete="' + (authMode === 'register' ? 'new-password' : 'current-password') + '"></div>' +
          (authMode === 'register'
            ? '<div class="form-group"><label class="form-label">' + esc(t('authConfirmPassword')) + '</label>' +
              '<input type="password" id="authConfirm" class="form-input" required minlength="6" autocomplete="new-password"></div>'
            : '') +
          '<button type="submit" class="btn btn-primary btn-lg">' + esc(authMode === 'register' ? t('authRegister') : t('authLogin')) + '</button>' +
        '</form>' +
      '</div>';

    app.querySelectorAll('.auth-tab').forEach(function (btn) {
      btn.addEventListener('click', function () {
        renderAuthForm(btn.getAttribute('data-mode'));
      });
    });
    document.getElementById('authForm').addEventListener('submit', handleAuthSubmit);
    renderI18n();
  }

  async function handleAuthSubmit(e) {
    e.preventDefault();
    const email = document.getElementById('authEmail').value.trim();
    const password = document.getElementById('authPassword').value;
    const btn = e.target.querySelector('button[type="submit"]');
    QwickUI.setButtonLoading(btn, true);

    try {
      if (authMode === 'register') {
        const confirm = document.getElementById('authConfirm').value;
        if (password !== confirm) {
          QwickUtils.showToast(t('authPasswordMismatch'));
          QwickUI.setButtonLoading(btn, false);
          return;
        }
        const name = document.getElementById('authName').value.trim();
        const data = await QwickAuth.signUp(email, password, name);
        if (data.session) {
          user = data.user;
          await routeAfterAuth();
        } else {
          QwickUtils.showToast(t('authSignupSuccess'));
          renderAuthForm('login');
        }
      } else {
        const data = await QwickAuth.signIn(email, password);
        user = data.user;
        await routeAfterAuth();
      }
    } catch (err) {
      QwickUtils.showToast(authErrorMessage(err));
      QwickUI.setButtonLoading(btn, false);
    }
  }

  function renderCreateForm() {
    loading.classList.add('hidden');
    dashboardReady = false;
    app.innerHTML =
      '<div class="card card-elevated">' +
        '<div class="hub-header mb-3">' +
          '<button type="button" class="btn btn-sm btn-secondary" id="backHubBtn">' + esc(t('backToHub')) + '</button>' +
        '</div>' +
        '<h2 class="card-title text-center">' + esc(t('createQueue')) + '</h2>' +
        '<p class="text-muted text-center mb-3">' + esc(t('tagline')) + '</p>' +
        '<form id="createForm">' +
          '<div class="form-group">' +
            '<label class="form-label">' + esc(t('queueName')) + '</label>' +
            '<input type="text" id="queueName" class="form-input" required maxlength="100" autofocus>' +
          '</div>' +
          '<div class="form-group">' +
            '<label class="form-label">' + esc(t('minutesPerTurnLabel')) + '</label>' +
            '<input type="number" id="minutesPerTurn" class="form-input" min="1" step="1" inputmode="numeric" value="5" required>' +
            '<p class="portal-hint text-muted">' + esc(t('minutesPerTurnHint')) + '</p>' +
          '</div>' +
          '<div class="form-group">' +
            '<label class="form-label">' + esc(t('dailyLimit')) + '</label>' +
            '<input type="number" id="dailyLimit" class="form-input" min="1" step="1" inputmode="numeric" placeholder="' + esc(t('dailyLimitUnlimited')) + '">' +
            '<p class="portal-hint text-muted">' + esc(t('dailyLimitHint')) + '</p>' +
          '</div>' +
          '<button type="submit" class="btn btn-primary btn-lg">' + esc(t('createQueue')) + '</button>' +
        '</form>' +
      '</div>';
    document.getElementById('createForm').addEventListener('submit', handleCreate);
    document.getElementById('backHubBtn').addEventListener('click', renderQueueHub);
    renderI18n();
  }

  async function renderQueueHub() {
    loading.classList.remove('hidden');
    dashboardReady = false;
    teardownDashboard();
    document.getElementById('logoutBtn').classList.remove('hidden');
    window.history.replaceState({}, '', 'admin.html');

    try {
      const { data, error } = await db().rpc('get_my_queues');
      if (error) throw error;
      myQueues = data || [];
    } catch (err) {
      loading.classList.add('hidden');
      QwickUtils.showToast(t('error'));
      return;
    }

    loading.classList.add('hidden');
    slug = '';
    queue = null;

    const listHtml = myQueues.length
      ? myQueues.map(function (q) {
          return '<a class="queue-hub-item" href="admin.html?q=' + encodeURIComponent(q.slug) + '">' +
            '<div class="queue-hub-name">' + esc(q.name) + '</div>' +
            '<span class="badge badge-' + q.status + '">' + esc(t('status_' + q.status)) + '</span>' +
            '<span class="text-muted queue-hub-meta">#' + q.current_number + ' · ' + esc(q.slug) + '</span>' +
          '</a>';
        }).join('')
      : '<p class="text-muted text-center empty-list">' + esc(t('noQueuesYet')) + '</p>';

    app.innerHTML =
      '<div class="card card-elevated">' +
        '<h2 class="card-title">' + esc(t('myQueues')) + '</h2>' +
        (user && user.email ? '<p class="text-muted mb-2">' + esc(user.email) + '</p>' : '') +
        '<div class="queue-hub-list mb-3">' + listHtml + '</div>' +
        '<button type="button" class="btn btn-primary btn-lg" id="newQueueBtn">' + esc(t('createNewQueue')) + '</button>' +
      '</div>';

    document.getElementById('newQueueBtn').addEventListener('click', renderCreateForm);
    renderI18n();
  }

  async function handleCreate(e) {
    e.preventDefault();
    const btn = e.target.querySelector('button');
    const minutesRaw = document.getElementById('minutesPerTurn').value.trim();
    const pMinutesPerTurn = parseInt(minutesRaw, 10);
    if (!pMinutesPerTurn || pMinutesPerTurn < 1) {
      QwickUtils.showToast(t('minutesPerTurnInvalid'));
      return;
    }
    const limitRaw = document.getElementById('dailyLimit').value.trim();
    let pDailyLimit = null;
    if (limitRaw !== '') {
      pDailyLimit = parseInt(limitRaw, 10);
      if (!pDailyLimit || pDailyLimit < 1) {
        QwickUtils.showToast(t('dailyLimitInvalid'));
        return;
      }
    }
    QwickUI.setButtonLoading(btn, true);
    try {
      const { data, error } = await db().rpc('create_queue', {
        p_name: document.getElementById('queueName').value.trim(),
        p_daily_limit: pDailyLimit,
        p_minutes_per_turn: pMinutesPerTurn,
      });
      if (error) throw error;
      slug = data.slug;
      queue = data;
      window.history.replaceState({}, '', '?q=' + slug);
      QwickUtils.showToast(t('newQueueCreated'));
      await buildDashboard();
    } catch (err) {
      QwickUI.setButtonLoading(btn, false);
      QwickUtils.showToast(authErrorMessage(err));
    }
  }

  async function fetchCustomers() {
    const todayStart = QwickUtils.getDbTodayStart();
    const { data } = await db().from('customers').select('*').eq('queue_id', queue.id)
      .gte('joined_at', todayStart)
      .in('status', ['waiting', 'called']).order('number', { ascending: true });
    customers = data || [];

    const { data: skipped } = await db().from('customers').select('*').eq('queue_id', queue.id)
      .eq('status', 'skipped').is('completed_at', null)
      .gte('joined_at', todayStart)
      .order('number', { ascending: false });
    skippedCustomers = skipped || [];
  }

  async function fetchStats() {
    const { data } = await db().rpc('get_queue_stats', { p_queue_id: queue.id });
    return data || { waiting: 0, completed_today: 0, avg_wait_minutes: 0 };
  }

  async function fetchAuditLogs() {
    const { data } = await db().rpc('get_queue_audit_logs', { p_queue_id: queue.id, p_limit: 30 });
    queueLogs = data || [];
  }

  async function refreshQueue() {
    const { data } = await db().rpc('verify_owner_access', { p_queue_id: queue.id });
    if (data && data.valid) queue = data;
  }

  function buildDashboardShell() {
    app.innerHTML =
      '<div class="admin-quick-nav">' +
        '<button type="button" class="admin-quick-link btn-link" id="hubLink">📋 ' + esc(t('backToHub')) + '</button>' +
        '<a class="admin-quick-link" id="quickDisplay" target="_blank" rel="noopener">📺 ' + esc(t('displayScreen')) + '</a>' +
        '<a class="admin-quick-link" id="quickJoin" target="_blank" rel="noopener">👤 ' + esc(t('previewJoinPage')) + '</a>' +
        '<button type="button" class="admin-quick-link btn-link" id="queueSettingsBtn">⚙️ ' + esc(t('queueSettings')) + '</button>' +
        '<button type="button" class="admin-quick-link btn-link" id="exportCsvBtn">📥 ' + esc(t('exportReportCsv')) + '</button>' +
      '</div>' +
      '<div class="queue-name-banner" id="queueBanner"></div>' +
      '<div class="stats-grid" id="statsGrid"></div>' +
      '<div class="admin-actions" id="actionBar">' +
        '<button class="btn btn-primary btn-lg" id="nextBtn" title="N">' + esc(t('next')) + '</button>' +
        '<button class="btn btn-accent btn-lg" id="skipBtn" title="S">' + esc(t('skip')) + '</button>' +
        '<button class="btn btn-secondary btn-lg" id="recallBtn" title="R">' + esc(t('recall')) + '</button>' +
      '</div>' +
      '<p class="keyboard-hint text-muted text-center mb-2" data-i18n="keyboardHint">' + esc(t('keyboardHint')) + '</p>' +
      '<div id="servingCard"></div>' +
      '<div class="card mb-3" id="listCard"><h3 class="card-subtitle mb-2">' + esc(t('customerList')) + '</h3><div id="listBody"></div></div>' +
      '<div class="card mb-3" id="skippedCard"><h3 class="card-subtitle mb-2">' + esc(t('skippedList')) + '</h3><div id="skippedBody"></div></div>' +
      '<div class="card mb-3" id="auditCard"><h3 class="card-subtitle mb-2">' + esc(t('activityLog')) + '</h3><div id="auditBody"></div></div>' +
      '<div class="admin-grid">' +
        '<div class="card" id="qrCard">' +
          '<h3 class="card-subtitle mb-2">' + esc(t('qrCode')) + '</h3>' +
          '<div class="qr-section"><div class="qr-wrapper"><canvas id="qrCanvas" width="240" height="240"></canvas></div>' +
          '<p class="portal-hint" id="qrScanHint" data-i18n="qrScanHint"></p>' +
          '<p class="portal-hint text-muted" data-i18n="qrCustomerFlow"></p>' +
          '<div class="btn-row">' +
            '<button class="btn btn-sm btn-secondary" id="downloadQR">' + esc(t('downloadQR')) + '</button>' +
            '<button class="btn btn-sm btn-outline" id="copyLink">' + esc(t('copyLink')) + '</button>' +
            '<a class="btn btn-sm btn-primary" id="displayLink" target="_blank" rel="noopener">' + esc(t('displayScreen')) + '</a>' +
          '</div></div></div>' +
        '<div class="card">' +
          '<h3 class="card-subtitle mb-2">' + esc(t('actions')) + '</h3>' +
          '<div class="btn-stack" id="statusActions"></div>' +
        '</div>' +
      '</div>';

    bindDashboardEvents();
    var joinUrl = QwickUtils.getQueueUrl(slug);
    QwickUtils.generateQR(document.getElementById('qrCanvas'), joinUrl, { size: 240 }).then(function (ok) {
      if (!ok) QwickUtils.showToast(t('qrFailed'));
    });
    document.getElementById('displayLink').href = QwickUtils.getDisplayUrl(slug);
    document.getElementById('quickDisplay').href = QwickUtils.getDisplayUrl(slug);
    document.getElementById('quickJoin').href = QwickUtils.getJoinUrl(slug);
    document.getElementById('hubLink').addEventListener('click', renderQueueHub);
    dashboardReady = true;
    registerAdminPush();
    subscribeRealtime();
  }

  async function buildDashboard() {
    loading.classList.remove('hidden');
    document.getElementById('logoutBtn').classList.remove('hidden');
    if (!dashboardReady) buildDashboardShell();
    await updateDashboard();
    loading.classList.add('hidden');
  }

  async function updateDashboard() {
    await fetchCustomers();
    const stats = await fetchStats();
    await fetchAuditLogs();
    detectNewCustomers(customers.filter(function (c) { return c.status === 'waiting'; }));
    const called = customers.find(function (c) { return c.status === 'called'; });
    const waiting = customers.filter(function (c) { return c.status === 'waiting'; });

    document.getElementById('queueBanner').innerHTML =
      esc(queue.name) + ' <span class="badge badge-' + queue.status + '">' + esc(t('status_' + queue.status)) + '</span>';

    var bookingsLabel = t('bookingsToday');
    var bookingsValue = stats.daily_limit != null
      ? stats.joined_today + ' / ' + stats.daily_limit
      : String(stats.joined_today || 0);

    document.getElementById('statsGrid').innerHTML =
      statCell(stats.waiting, t('waitingCount')) +
      statCell(bookingsValue, bookingsLabel) +
      statCell((stats.minutes_per_turn || queue.minutes_per_turn || 5) + ' ' + t('avgWaitUnit'), t('minutesPerTurn')) +
      statCell(stats.skipped_today || 0, t('skippedToday')) +
      statCell(stats.completed_today, t('completedToday'));

    if (stats.limit_reached) {
      document.getElementById('queueBanner').innerHTML +=
        ' <span class="badge badge-closed">' + esc(t('dailyLimitReachedTitle')) + '</span>';
    }

    document.getElementById('servingCard').innerHTML = called ? (
      '<div class="card serving-card mb-2">' +
        '<div class="number-display" style="padding:12px 16px;">' +
          '<div class="label">' + esc(t('servingNow')) + '</div>' +
          '<div class="number" style="font-size:3rem;">' + called.number + '</div>' +
          '<div class="text-muted mt-1">' + esc(called.name) + '</div>' +
        '</div></div>'
    ) : '';

    document.getElementById('listBody').innerHTML = waiting.length ? (
      '<div class="table-wrapper"><table><thead><tr>' +
        '<th>' + esc(t('number')) + '</th><th>' + esc(t('name')) + '</th><th>' + esc(t('status')) + '</th><th>' + esc(t('actions')) + '</th>' +
      '</tr></thead><tbody>' +
      waiting.map(function (c, i) {
        var isNearTurn = i > 0 && i <= 3;
        var msg = t('notifyWhatsappNearBody')
          .replace('{name}', c.name || '')
          .replace('{n}', String(c.number || ''));
        var wa = c.phone ? buildWaMeLink(c.phone, msg) : '';
        var btn = '—';
        if (isNearTurn) {
          btn = wa
            ? '<a class="btn btn-sm btn-secondary" target="_blank" rel="noopener" href="' + esc(wa) + '">' + esc(t('whatsappOpen')) + '</a>'
            : '<button type="button" class="btn btn-sm btn-outline" disabled>' + esc(t('whatsappMissingPhone')) + '</button>';
        }
        return '<tr class="' + (i === 0 ? 'current-row' : '') + '"><td>' + c.number + '</td><td>' + esc(c.name) + '</td>' +
          '<td><span class="badge badge-waiting">' + esc(t('status_waiting')) + '</span></td><td>' + btn + '</td></tr>';
      }).join('') +
      '</tbody></table></div>'
    ) : '<p class="text-muted text-center empty-list">' + esc(t('noWaiting')) + '</p>';

    document.getElementById('skippedBody').innerHTML = skippedCustomers.length ? (
      '<div class="table-wrapper"><table><thead><tr>' +
        '<th>' + esc(t('number')) + '</th><th>' + esc(t('name')) + '</th><th>' + esc(t('actions')) + '</th>' +
      '</tr></thead><tbody>' +
      skippedCustomers.map(function (c) {
        return '<tr><td>' + c.number + '</td><td>' + esc(c.name) + '</td>' +
          '<td><button type="button" class="btn btn-sm btn-secondary" data-restore-id="' + c.id + '">' +
          esc(t('restoreTurn')) + '</button></td></tr>';
      }).join('') +
      '</tbody></table></div>'
    ) : '<p class="text-muted text-center empty-list">' + esc(t('noSkipped')) + '</p>';

    app.querySelectorAll('[data-restore-id]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        restoreSkipped(btn.getAttribute('data-restore-id'));
      });
    });

    document.getElementById('auditBody').innerHTML = queueLogs.length ? (
      '<div class="table-wrapper"><table><thead><tr>' +
        '<th>' + esc(t('time')) + '</th><th>' + esc(t('action')) + '</th><th>' + esc(t('details')) + '</th>' +
      '</tr></thead><tbody>' +
      queueLogs.map(function (l) {
        var actionKey = 'audit_' + l.action;
        var actionText = t(actionKey);
        if (actionText === actionKey) actionText = l.action;
        return '<tr><td>' + esc(QwickUtils.formatTime(l.created_at, QwickI18n.getLang())) + '</td>' +
          '<td>' + esc(actionText) + '</td>' +
          '<td>' + esc(formatAuditDetails(l)) + '</td></tr>';
      }).join('') +
      '</tbody></table></div>'
    ) : '<p class="text-muted text-center empty-list">' + esc(t('noActivityLog')) + '</p>';

    document.getElementById('statusActions').innerHTML =
      (queue.status === 'active'
        ? '<button class="btn btn-secondary" id="pauseBtn">' + esc(t('pause')) + '</button>'
        : '<button class="btn btn-primary" id="resumeBtn">' + esc(t('resume')) + '</button>') +
      '<button class="btn btn-accent" id="closeBtn">' + esc(t('close')) + '</button>';

    bindStatusEvents();
    renderI18n();

    if (queue && lastQueueStatus && queue.status !== lastQueueStatus) {
      QwickNotify.adminQueueStatus(queue.status);
    }
    lastQueueStatus = queue.status;
  }

  function detectNewCustomers(waiting) {
    if (!waitingSnapshotReady) {
      lastWaitingSnapshot = waiting.map(function (c) { return c.id; });
      waitingSnapshotReady = true;
      return;
    }
    var prev = new Set(lastWaitingSnapshot);
    waiting.forEach(function (c) {
      if (!prev.has(c.id)) {
        QwickNotify.adminNewCustomer(c.name, c.number, waiting.length);
      }
    });
    lastWaitingSnapshot = waiting.map(function (c) { return c.id; });
  }

  function statCell(value, label) {
    return '<div class="stat-card"><div class="stat-value">' + esc(String(value)) + '</div><div class="stat-label">' + esc(label) + '</div></div>';
  }

  function formatAuditDetails(log) {
    var d = (log && log.details) || {};
    if (d.customer_name && d.number) return d.customer_name + ' #' + d.number;
    if (d.status) return t('status_' + d.status) || d.status;
    if (d.minutes_per_turn || d.daily_limit !== undefined) {
      var lim = d.daily_limit == null ? t('dailyLimitUnlimited') : String(d.daily_limit);
      return t('minutesPerTurn') + ': ' + d.minutes_per_turn + ' · ' + t('dailyLimit') + ': ' + lim;
    }
    return '—';
  }

  async function openQueueSettings() {
    var minInput = window.prompt(t('minutesPerTurnPrompt'), String(queue.minutes_per_turn || 5));
    if (minInput === null) return;
    var mins = parseInt(String(minInput).trim(), 10);
    if (!mins || mins < 1) {
      QwickUtils.showToast(t('minutesPerTurnInvalid'));
      return;
    }

    var currentLimit = queue.daily_limit == null ? '' : String(queue.daily_limit);
    var limInput = window.prompt(t('dailyLimitPrompt'), currentLimit);
    if (limInput === null) return;
    limInput = String(limInput).trim();
    var lim = null;
    if (limInput !== '') {
      lim = parseInt(limInput, 10);
      if (!lim || lim < 1) {
        QwickUtils.showToast(t('dailyLimitInvalid'));
        return;
      }
    }

    try {
      var res = await db().rpc('admin_update_queue_settings', {
        p_queue_id: queue.id,
        p_minutes_per_turn: mins,
        p_daily_limit: lim,
      });
      if (res.error) throw res.error;
      await refreshQueue();
      await updateDashboard();
      QwickUtils.showToast(t('settingsSaved'));
    } catch (e) {
      QwickUtils.showToast(t('error'));
    }
  }

  async function exportDailyCsv() {
    try {
      var todayStart = QwickUtils.getDbTodayStart();
      var result = await db().from('customers').select('*').eq('queue_id', queue.id)
        .gte('joined_at', todayStart).order('number', { ascending: true });
      if (result.error) throw result.error;
      var all = result.data || [];
      var headers = ['number', 'name', 'phone', 'status', 'joined_at', 'called_at', 'completed_at'];
      var lines = [headers.join(',')];
      all.forEach(function (c) {
        var row = [
          c.number,
          c.name || '',
          c.phone || '',
          c.status || '',
          c.joined_at || '',
          c.called_at || '',
          c.completed_at || '',
        ].map(function (v) {
          var s = String(v == null ? '' : v).replace(/"/g, '""');
          return '"' + s + '"';
        }).join(',');
        lines.push(row);
      });
      var blob = new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8;' });
      var url = URL.createObjectURL(blob);
      var a = document.createElement('a');
      a.href = url;
      a.download = 'qwick-' + slug + '-daily-report.csv';
      a.click();
      URL.revokeObjectURL(url);
      QwickUtils.showToast(t('reportDownloaded'));
    } catch (e) {
      QwickUtils.showToast(t('error'));
    }
  }

  function bindDashboardEvents() {
    document.getElementById('nextBtn').addEventListener('click', function () { adminAction('admin_next_customer'); });
    document.getElementById('skipBtn').addEventListener('click', function () { adminAction('admin_skip_customer', true); });
    document.getElementById('recallBtn').addEventListener('click', function () { adminAction('admin_recall_customer'); });
    document.getElementById('copyLink').addEventListener('click', function () {
      QwickUtils.copyText(QwickUtils.getQueueUrl(slug)).then(function () { QwickUtils.showToast(t('linkCopied')); });
    });
    document.getElementById('downloadQR').addEventListener('click', function () {
      var link = document.createElement('a');
      link.download = 'qwick-' + slug + '.png';
      link.href = document.getElementById('qrCanvas').toDataURL('image/png');
      link.click();
    });
    document.getElementById('queueSettingsBtn').addEventListener('click', openQueueSettings);
    document.getElementById('exportCsvBtn').addEventListener('click', exportDailyCsv);
    document.addEventListener('keydown', onKeyboard);
  }

  function bindStatusEvents() {
    var pause = document.getElementById('pauseBtn');
    if (pause) pause.onclick = function () { setStatus('paused'); };
    var resume = document.getElementById('resumeBtn');
    if (resume) resume.onclick = function () { setStatus('active'); };
    document.getElementById('closeBtn').onclick = async function () {
      if (await QwickUI.confirm(t('confirmClose'))) setStatus('closed');
    };
  }

  function onKeyboard(e) {
    if (!dashboardReady || e.target.matches('input, textarea')) return;
    if (e.key === 'n' || e.key === 'N') adminAction('admin_next_customer');
    if (e.key === 's' || e.key === 'S') adminAction('admin_skip_customer', true);
    if (e.key === 'r' || e.key === 'R') adminAction('admin_recall_customer');
  }

  async function restoreSkipped(customerId) {
    try {
      const { data, error } = await db().rpc('admin_restore_skipped', {
        p_queue_id: queue.id,
        p_customer_id: customerId,
      });
      if (error) throw error;
      if (data && data.success === false) {
        QwickUtils.showToast(data.message === 'ALREADY_SERVING' ? t('restoreTurnFailed') : t('error'));
        return;
      }
      if (data && data.customer) {
        QwickNotify.adminRecalled(data.customer.name, data.customer.number);
        dispatchPushFromAdmin('admin_recall_customer', data);
      }
      await refreshQueue();
      await updateDashboard();
    } catch (err) {
      QwickUtils.showToast(t('error'));
    }
  }

  async function adminAction(fn, needsConfirm) {
    if (needsConfirm && !(await QwickUI.confirm(t('confirmSkip')))) return;
    try {
      const { data, error } = await db().rpc(fn, { p_queue_id: queue.id });
      if (error) throw error;
      if (data && data.success === false) {
        QwickNotify.adminNoWaiting();
      } else if (data && data.success && data.customer) {
        var c = data.customer;
        if (fn === 'admin_next_customer') QwickNotify.adminNextCalled(c.name, c.number);
        if (fn === 'admin_skip_customer') QwickNotify.adminSkipped(c.name, c.number);
        if (fn === 'admin_recall_customer') QwickNotify.adminRecalled(c.name, c.number);
        dispatchPushFromAdmin(fn, data);
      }
      await refreshQueue();
      await updateDashboard();
    } catch (err) {
      QwickUtils.showToast(t('error'));
    }
  }

  async function setStatus(status) {
    try {
      const { error } = await db().rpc('admin_set_queue_status', { p_queue_id: queue.id, p_status: status });
      if (error) throw error;
      dispatchPushFromAdmin('admin_set_queue_status', { status: status });
      await refreshQueue();
      await updateDashboard();
    } catch (err) {
      QwickUtils.showToast(t('error'));
    }
  }

  function subscribeRealtime() {
    if (subscription) db().removeChannel(subscription);
    subscription = db().channel('admin-' + queue.id)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'customers', filter: 'queue_id=eq.' + queue.id },
        refreshDashboard)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'queues', filter: 'id=eq.' + queue.id },
        function () { refreshQueue().then(refreshDashboard); })
      .subscribe(function (status) { QwickUI.onChannelStatus(status); });
    QwickUI.initConnectionMonitor();
  }

  function teardownDashboard() {
    dashboardReady = false;
    waitingSnapshotReady = false;
    if (subscription) { db().removeChannel(subscription); subscription = null; }
    document.removeEventListener('keydown', onKeyboard);
  }

  async function routeAfterAuth() {
    user = await QwickAuth.getUser();
    slug = QwickUtils.getSlug();

    if (slug) {
      try {
        const { data } = await db().rpc('get_queue_by_slug', { p_slug: slug });
        if (data) {
          const { data: access } = await db().rpc('verify_owner_access', { p_queue_id: data.id });
          if (access && access.valid) {
            queue = access;
            await buildDashboard();
            return;
          }
        }
      } catch (e) { /* fall through to hub */ }
    }

    await renderQueueHub();
  }

  async function init() {
    QwickNotify.init({ role: 'admin' });
    if (!QwickUtils.isConfigured()) {
      loading.classList.add('hidden');
      app.innerHTML = '<div class="empty-state"><p>' + esc(t('configMissing')) + '</p></div>';
      return;
    }

    QwickAuth.onAuthChange(function (event) {
      if (event === 'SIGNED_OUT') {
        teardownDashboard();
        slug = '';
        queue = null;
        user = null;
        document.getElementById('logoutBtn').classList.add('hidden');
        renderAuthForm('login');
      }
    });

    const session = await QwickAuth.getSession();
    if (!session) {
      renderAuthForm('login');
      return;
    }

    await routeAfterAuth();
  }

  document.getElementById('langToggle').addEventListener('click', function () {
    QwickI18n.toggle();
    if (dashboardReady) updateDashboard();
    else if (app.querySelector('#authForm')) renderAuthForm(authMode);
    else if (app.querySelector('#newQueueBtn')) renderQueueHub();
    else renderI18n();
  });

  document.getElementById('logoutBtn').addEventListener('click', async function () {
    try {
      await QwickAuth.signOut();
    } catch (err) {
      QwickUtils.showToast(t('error'));
    }
  });

  init();
})();
