// ============================================================================
// 页面登录守卫（common/auth-guard.js）
// ----------------------------------------------------------------------------
// 用法：在需要登录的业务页面 <head> 中引入一次
//   <script src="/common/auth-guard.js"></script>
//
// 职责：
//   1. 未登录 / 会话过期 → 跳转 /login.html?redirect=<当前页>，登录后回跳原页面
//   2. 角色隔离：运营端 ops 可访问全部模块；客户端 client 仅允许白名单页面
//   3. 侧边栏底部注入当前用户信息 + 退出登录（仅一处维护，业务页面零改动）
//   4. 暴露 window.HZAuth = { user, logout } 供页面按需使用
// 注意：真正的数据门禁在服务端（api/router.js 对 /api/* 校验会话 Cookie），
//       本脚本只负责页面跳转与体验，不能替代后端鉴权。
// ============================================================================
(function () {
  'use strict';

  var LOGIN_PAGE = '/login.html';
  var SIDEBAR_ID = 'hz-auth-user';

  // 客户端（企业用户）页面白名单：首页 / 新建订单（下单全流程）/ 我的订单 / 物流跟踪 / 企业信息；
  // 运营端（ops）不设限制，可访问全部模块
  var CLIENT_ALLOW_EXACT = [
    '/index.html',
    '/business/orders.html',
    '/transport/transport.html',
    '/profile.html'
  ];
  var CLIENT_ALLOW_PREFIX = ['/business/flow/'];   // 订单管理：新建订单 / 港口 / 运力 / 运输方案 / 详情

  function isClientAllowed(path) {
    if (CLIENT_ALLOW_EXACT.indexOf(path) !== -1) return true;
    for (var i = 0; i < CLIENT_ALLOW_PREFIX.length; i++) {
      if (path.indexOf(CLIENT_ALLOW_PREFIX[i]) === 0) return true;
    }
    return false;
  }

  var ROLE_TEXT = { ops: '运营端 · 平台管理员', client: '客户端 · 企业用户' };

  function currentPath() {
    var p = location.pathname;
    if (p.charAt(p.length - 1) === '/') p += 'index.html';
    if (p.indexOf('.', p.lastIndexOf('/')) === -1) p += '.html';
    return p;
  }

  function goLogin() {
    var back = encodeURIComponent(location.pathname + location.search);
    location.replace(LOGIN_PAGE + '?redirect=' + back);
  }

  /* ---------- 样式（自包含，避免依赖各页面是否引入 common.css） ---------- */
  function injectStyle() {
    var css =
      '#hz-auth-user{display:flex;align-items:center;gap:10px;margin:auto 10px 12px;padding:10px;' +
      'border:1px solid var(--gray-300,#E5E6EB);border-radius:8px;background:var(--gray-200,#F2F3F5);}' +
      '#hz-auth-user .hz-avatar{width:32px;height:32px;border-radius:50%;background:#4080FF;color:#fff;' +
      'display:grid;place-items:center;font-size:14px;font-weight:600;flex-shrink:0;}' +
      '#hz-auth-user .hz-uinfo{min-width:0;flex:1;}' +
      '#hz-auth-user .hz-uname{font-size:13px;font-weight:600;color:#1D2129;white-space:nowrap;' +
      'overflow:hidden;text-overflow:ellipsis;}' +
      '#hz-auth-user .hz-urole{font-size:11px;color:#86909C;margin-top:2px;white-space:nowrap;' +
      'overflow:hidden;text-overflow:ellipsis;}' +
      '#hz-auth-user .hz-logout{border:none;background:transparent;color:#86909C;font-size:12px;' +
      'cursor:pointer;padding:4px 6px;border-radius:4px;flex-shrink:0;}' +
      '#hz-auth-user .hz-logout:hover{background:#fff;color:#F53F3F;}' +
      '.sidebar.collapsed #hz-auth-user{padding:8px 6px;gap:0;justify-content:center;}' +
      '.sidebar.collapsed #hz-auth-user .hz-uinfo,.sidebar.collapsed #hz-auth-user .hz-logout{display:none;}' +
      '#hz-auth-deny{position:fixed;inset:0;z-index:99999;background:#F2F3F5;display:flex;' +
      'align-items:center;justify-content:center;padding:24px;}' +
      '#hz-auth-deny .hz-deny-card{background:#fff;border-radius:12px;padding:40px 44px;' +
      'box-shadow:0 4px 24px rgba(0,0,0,.06);text-align:center;max-width:460px;}' +
      '#hz-auth-deny .hz-deny-code{font-size:44px;font-weight:700;color:#4080FF;line-height:1;}' +
      '#hz-auth-deny h2{font-size:18px;color:#1D2129;margin:14px 0 8px;}' +
      '#hz-auth-deny p{font-size:14px;color:#86909C;line-height:1.7;}' +
      '#hz-auth-deny .hz-deny-actions{margin-top:22px;display:flex;gap:12px;justify-content:center;}' +
      '#hz-auth-deny a,#hz-auth-deny button{height:38px;padding:0 20px;border-radius:8px;font-size:14px;' +
      'display:inline-flex;align-items:center;text-decoration:none;cursor:pointer;font-family:inherit;}' +
      '#hz-auth-deny a{background:#4080FF;color:#fff;border:none;}' +
      '#hz-auth-deny button{background:#fff;color:#4E5969;border:1px solid #E5E6EB;}';
    var el = document.createElement('style');
    el.textContent = css;
    document.head.appendChild(el);
  }

  /* ---------- 侧边栏用户信息 ---------- */
  function renderUser(user) {
    var sidebar = document.querySelector('.sidebar');
    if (!sidebar || document.getElementById(SIDEBAR_ID)) return;

    var box = document.createElement('div');
    box.id = SIDEBAR_ID;
    box.innerHTML =
      '<div class="hz-avatar"></div>' +
      '<div class="hz-uinfo"><div class="hz-uname"></div><div class="hz-urole"></div></div>' +
      '<button class="hz-logout" type="button" title="退出登录">退出</button>';
    box.querySelector('.hz-avatar').textContent = (user.displayName || user.username || 'U').charAt(0);
    box.querySelector('.hz-uname').textContent = user.orgName || user.displayName || user.username;
    box.querySelector('.hz-urole').textContent = ROLE_TEXT[user.role] || user.role;
    box.querySelector('.hz-uname').title = box.querySelector('.hz-uname').textContent;
    box.querySelector('.hz-logout').addEventListener('click', logout);
    sidebar.appendChild(box);
  }

  /* ---------- 无权限面板 ---------- */
  function renderDenied(user) {
    var mask = document.createElement('div');
    mask.id = 'hz-auth-deny';
    mask.innerHTML =
      '<div class="hz-deny-card">' +
      '<div class="hz-deny-code">403</div>' +
      '<h2>当前账号无权访问该模块</h2>' +
      '<p>你正以「' + (ROLE_TEXT[user.role] || user.role) + '」身份登录，<br>该页面仅对运营端开放。如需使用请联系平台管理员开通权限。</p>' +
      '<div class="hz-deny-actions"><a href="/index.html">返回首页</a><button type="button" id="hz-deny-logout">退出登录</button></div>' +
      '</div>';
    (document.body || document.documentElement).appendChild(mask);
    mask.querySelector('#hz-deny-logout').addEventListener('click', logout);
  }

  /* ---------- 退出登录 ---------- */
  function logout() {
    // 先消费完响应体再跳转：避免 location.replace 掐断流式响应体产生
    // net::ERR_ABORTED 日志，并确保服务端确认登出后才离开页面
    fetch('/api/auth/logout', { method: 'POST', credentials: 'same-origin' })
      .then(function (resp) { return resp.json().catch(function () { /* 非 JSON 响应忽略 */ }); })
      .catch(function () { /* 网络异常也照常跳转，服务端会话到期自动失效 */ })
      .then(function () { location.replace(LOGIN_PAGE); });
  }

  /* ---------- 进入页面时校验 ---------- */
  function onReady(fn) {
    if (document.body) fn();
    else document.addEventListener('DOMContentLoaded', fn, { once: true });
  }

  function boot() {
    injectStyle();
    fetch('/api/auth/me', { credentials: 'same-origin' })
      .then(function (resp) {
        if (resp.status === 401) { goLogin(); return null; }
        return resp.json().catch(function () { return null; });
      })
      .then(function (body) {
        if (!body || !body.ok || !body.data || !body.data.user) return;
        var user = body.data.user;

        window.HZAuth = { user: user, logout: logout };
        document.documentElement.setAttribute('data-hz-role', user.role);

        onReady(function () {
          // 角色隔离：客户端仅允许白名单页面
          if (user.role !== 'ops' && !isClientAllowed(currentPath())) {
            renderDenied(user);
            return;
          }
          renderUser(user);
          // 通知导航组件按角色裁剪菜单（common/fetch.js 监听）
          document.dispatchEvent(new CustomEvent('hz:auth-ready', { detail: { user: user } }));
        });
      })
      .catch(function (err) {
        // 服务不可用时不跳转，避免把「服务器未启动」误判为「未登录」而反复重定向
        console.error('[auth-guard] 登录状态校验失败：', err);
      });
  }

  // 立即发起校验（尽早触发跳转，避免页面先拉数据再被拦下的闪烁）
  boot();
})();
