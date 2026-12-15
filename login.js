// ============================================================
// 登录页逻辑（login.html）
//  - 双端切换：客户端 client（企业用户）/ 运营端 ops（平台管理员）
//  - 提交 POST /api/auth/login，成功后按角色跳转对应落地页
//  - 已登录用户直接跳转，避免重复登录
// 依赖：无（原生 fetch；会话由后端 httpOnly Cookie 维护）
// ============================================================
(function () {
  'use strict';

  var LANDING = {
    ops: '/business/flow/order-new.html',   // 运营端：PRD F1「登录即建单」
    client: '/business/flow/order-new.html' // 客户端：订单管理（可用模块之一）
  };
  var LAST_USER_KEY = 'hz_last_username';

  var $ = function (id) { return document.getElementById(id); };

  var role = 'client';
  var submitting = false;

  /* ---------- 提示 ---------- */
  function alertBox(msg, ok) {
    var el = $('alert');
    el.textContent = msg || '';
    el.className = 'auth-alert' + (msg ? ' show' : '') + (ok ? ' ok' : '');
  }

  function setHint(id, msg, wrapId) {
    var el = $(id);
    el.textContent = msg || '';
    el.className = 'field-hint' + (msg ? ' err' : '');
    if (wrapId) $(wrapId).classList.toggle('err', !!msg);
  }

  /* ---------- 角色切换 ---------- */
  function applyRole(next) {
    role = next;
    Array.prototype.forEach.call(document.querySelectorAll('.role-tab'), function (tab) {
      var on = tab.dataset.role === role;
      tab.classList.toggle('active', on);
      tab.setAttribute('aria-selected', on ? 'true' : 'false');
    });

    var isOps = role === 'ops';
    $('accountLabel').textContent = isOps ? '管理员账号' : '企业账号';
    $('username').placeholder = isOps ? '请输入管理员账号' : '请输入企业账号';
    $('footReg').hidden = isOps;
    alertBox('');
    setHint('hintUser', '', 'wrapUser');
    setHint('hintPass', '', 'wrapPass');
  }

  /* ---------- 密码可见切换 ---------- */
  var EYE_ON = '<path d="M2 12s3.6-6.5 10-6.5S22 12 22 12s-3.6 6.5-10 6.5S2 12 2 12z"/><circle cx="12" cy="12" r="2.6"/>';
  var EYE_OFF = '<path d="M3 3l18 18"/><path d="M10.6 6.1A9.9 9.9 0 0 1 12 5.5c6.4 0 10 6.5 10 6.5a17 17 0 0 1-3.4 4.2"/><path d="M6.5 7.8A17 17 0 0 0 2 12s3.6 6.5 10 6.5a9.6 9.6 0 0 0 3.4-.6"/>';

  function toggleEye() {
    var input = $('password');
    var show = input.type === 'password';
    input.type = show ? 'text' : 'password';
    $('eyeIcon').innerHTML = show ? EYE_OFF : EYE_ON;
    $('eyeBtn').setAttribute('aria-label', show ? '隐藏密码' : '显示密码');
    $('eyeBtn').title = show ? '隐藏密码' : '显示密码';
  }

  /* ---------- 跳转目标（防开放重定向：仅接受站内相对路径） ---------- */
  function safeRedirect(fallback) {
    var raw = new URLSearchParams(location.search).get('redirect');
    if (!raw) return fallback;
    var path = decodeURIComponent(raw);
    if (path.charAt(0) !== '/' || path.indexOf('//') === 0) return fallback;
    if (/^\/(login|register)(\.html)?(\?|$)/.test(path)) return fallback;
    return path;
  }

  /* ---------- 提交 ---------- */
  function submit(e) {
    if (e) e.preventDefault();
    if (submitting) return;

    var username = $('username').value.trim();
    var password = $('password').value;
    var bad = false;
    if (!username) { setHint('hintUser', role === 'ops' ? '请输入管理员账号' : '请输入企业账号', 'wrapUser'); bad = true; }
    if (!password) { setHint('hintPass', '请输入密码', 'wrapPass'); bad = true; }
    if (bad) return;

    submitting = true;
    var btn = $('btnLogin');
    btn.disabled = true;
    btn.textContent = '登录中…';
    alertBox('');

    fetch('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: username, password: password, role: role }),
      credentials: 'same-origin'
    }).then(function (resp) {
      return resp.json().catch(function () { return {}; }).then(function (body) {
        if (!resp.ok || !body.ok) {
          throw new Error((body.error && body.error.message) || '登录失败，请稍后重试');
        }
        return body.data.user;
      });
    }).then(function (user) {
      try { localStorage.setItem(LAST_USER_KEY, user.username); } catch (err) { /* 忽略存储异常 */ }
      location.replace(safeRedirect(LANDING[user.role] || '/index.html'));
    }).catch(function (err) {
      alertBox(err.message || '网络异常，请检查本地服务器是否已启动');
      $('password').select();
      submitting = false;
      btn.disabled = false;
      btn.textContent = '登录';
    });
  }

  /* ---------- 初始化 ---------- */
  function init() {
    $('roleTabs').addEventListener('click', function (e) {
      var tab = e.target.closest('.role-tab');
      if (tab && tab.dataset.role !== role) applyRole(tab.dataset.role);
    });
    $('loginForm').addEventListener('submit', submit);
    $('eyeBtn').addEventListener('click', toggleEye);

    // 记住上次登录账号，减少重复输入
    try {
      var last = localStorage.getItem(LAST_USER_KEY);
      if (last) $('username').value = last;
    } catch (err) { /* 忽略存储异常 */ }
    if ($('username').value) $('password').focus(); else $('username').focus();

    // 已登录：直接进入落地页（带 ?switch=1 时留在登录页，便于切换账号）
    if (new URLSearchParams(location.search).has('switch')) return;
    fetch('/api/auth/me', { credentials: 'same-origin' })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (body) {
        if (body && body.ok && body.data && body.data.user) {
          var u = body.data.user;
          location.replace(safeRedirect(LANDING[u.role] || '/index.html'));
        }
      })
      .catch(function () { /* 未登录或服务未启动：停留在登录页 */ });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
