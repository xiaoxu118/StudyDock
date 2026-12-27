(function () {
  'use strict';

  const { ICON, paintStatic } = window.SDIcons;
  const api = window.StudyDock;
  const params = new URLSearchParams(window.location.search);
  const mode = params.get('mode') === 'saved' ? 'saved' : 'tray';

  function applyFont(fontStyle) {
    document.documentElement.setAttribute('data-font', fontStyle === 'system' ? 'system' : 'cute');
  }

  applyFont(params.get('font'));
  paintStatic();

  const root = document.getElementById('bubbleRoot');

  if (mode === 'saved') {
    root.innerHTML =
      '<div class="saved-pill" id="savedPill" role="status" aria-live="polite">' +
      ICON['check-circle'] +
      '<span>已保存</span>' +
      '</div>';
    const pill = document.getElementById('savedPill');
    if (pill) {
      pill.addEventListener('click', () => {
        api.bubbleAction('dismiss').catch(() => {});
      });
    }
  } else {
    root.innerHTML =
      '<div class="tray-rest-card" id="trayRest" role="dialog" aria-label="小待办在托盘运行">' +
      '<div class="tray-rest-top">' +
      '<span class="tray-rest-logo"><span class="logo" data-logo></span></span>' +
      '<strong>小待办在托盘运行</strong>' +
      '</div>' +
      '<div class="tray-rest-actions">' +
      '<button class="btn primary sm" id="restOpen" type="button">打开主窗口</button>' +
      '<button class="btn ghost sm" id="restQuick" type="button">快速新建</button>' +
      '</div>' +
      '</div>';
    paintStatic();
    const openBtn = document.getElementById('restOpen');
    const quickBtn = document.getElementById('restQuick');
    if (openBtn) {
      openBtn.addEventListener('click', () => {
        api.bubbleAction('open-main').catch(() => {});
      });
    }
    if (quickBtn) {
      quickBtn.addEventListener('click', () => {
        api.bubbleAction('open-quick').catch(() => {});
      });
    }
  }

  /* Sync font from the latest persisted settings as well (query param avoids flash). */
  api
    .getData()
    .then((data) => {
      if (data && data.settings) applyFont(data.settings.fontStyle);
    })
    .catch(() => {});
})();
