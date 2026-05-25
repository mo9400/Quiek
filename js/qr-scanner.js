/**
 * Qwick — In-app QR scanner (camera)
 */
(function () {
  var scanner = null;
  var scannerRunning = false;
  var overlay = null;
  var onSuccessCb = null;
  var closing = false;

  function t(key) { return QwickI18n.t(key); }

  function destroyOverlay() {
    if (!overlay) return;
    overlay.classList.remove('show');
    var el = overlay;
    overlay = null;
    setTimeout(function () {
      if (el.parentNode) el.parentNode.removeChild(el);
    }, 200);
  }

  function safeStopScanner() {
    if (!scanner) return Promise.resolve();
    if (!scannerRunning) {
      try { scanner.clear(); } catch (_) { /* not started */ }
      scanner = null;
      return Promise.resolve();
    }
    return scanner.stop().catch(function () { /* already stopped */ }).finally(function () {
      scannerRunning = false;
      try { scanner.clear(); } catch (_) { /* ignore */ }
      scanner = null;
    });
  }

  function close() {
    if (closing) return;
    closing = true;
    safeStopScanner().finally(function () {
      destroyOverlay();
      onSuccessCb = null;
      closing = false;
    });
  }

  function failStart(err) {
    console.warn('[Qwick] Camera error:', err);
    var msg = t('scanQrCameraDenied');
    if (err && (err.name === 'NotAllowedError' || String(err).indexOf('NotAllowed') >= 0)) {
      msg = t('scanQrPermissionDismissed');
    } else if (location.protocol === 'file:') {
      msg = t('scanQrNeedsHttps');
    }
    QwickUtils.showToast(msg);
    safeStopScanner().finally(function () {
      destroyOverlay();
      onSuccessCb = null;
    });
  }

  function handleScan(decodedText) {
    var slug = QwickUtils.extractSlug(decodedText);
    if (!slug) {
      QwickUtils.showToast(t('scanQrInvalid'));
      return;
    }
    var cb = onSuccessCb;
    close();
    if (cb) cb(slug);
    else window.location.href = QwickUtils.getJoinUrl(slug);
  }

  function startCamera() {
    if (typeof Html5Qrcode === 'undefined') {
      QwickUtils.showToast(t('scanQrLibraryMissing'));
      destroyOverlay();
      return;
    }

    if (location.protocol === 'file:') {
      failStart(new Error('FILE_PROTOCOL'));
      return;
    }

    scanner = new Html5Qrcode('qr-reader');
    scannerRunning = false;
    var config = { fps: 10, qrbox: { width: 250, height: 250 }, aspectRatio: 1 };

    function onStarted() {
      scannerRunning = true;
    }

    Html5Qrcode.getCameras().then(function (cameras) {
      if (!cameras || !cameras.length) throw new Error('NO_CAMERA');
      var back = cameras.find(function (c) {
        return /back|rear|environment/i.test(c.label || '');
      });
      var cameraId = (back || cameras[cameras.length - 1]).id;
      return scanner.start(cameraId, config, handleScan, function () {}).then(onStarted);
    }).catch(function () {
      if (!scanner) throw new Error('NO_SCANNER');
      return scanner.start({ facingMode: 'environment' }, config, handleScan, function () {}).then(onStarted);
    }).catch(failStart);
  }

  window.QwickQRScanner = {
    open(options) {
      options = options || {};
      onSuccessCb = options.onSuccess || null;

      safeStopScanner().finally(function () {
        destroyOverlay();

        overlay = document.createElement('div');
        overlay.className = 'modal-overlay qr-scanner-overlay';
        overlay.innerHTML =
          '<div class="modal qr-scanner-modal">' +
            '<h2 class="qr-scanner-title">' + QwickUI.escape(t('scanQrTitle')) + '</h2>' +
            '<div id="qr-reader" class="qr-reader-wrap"></div>' +
            '<p class="portal-hint qr-scanner-hint">' + QwickUI.escape(t('scanQrHint')) + '</p>' +
            '<button type="button" class="btn btn-secondary btn-lg" id="qrScannerClose">' +
              QwickUI.escape(t('scanQrClose')) +
            '</button>' +
          '</div>';

        document.body.appendChild(overlay);
        requestAnimationFrame(function () { overlay.classList.add('show'); });

        overlay.querySelector('#qrScannerClose').addEventListener('click', close);
        overlay.addEventListener('click', function (e) {
          if (e.target === overlay) close();
        });

        startCamera();
      });
    },

    close: close,
  };
})();
