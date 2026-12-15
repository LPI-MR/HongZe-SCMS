// ============================================================
// 注册页逻辑（register.html）
//  - 客户端：自助注册（企业信息 + 登录账号密码），成功后自动登录并进入客户端落地页
//  - 运营端：不开放注册，仅展示开通说明（账号由平台管理员创建）
//  - 提交 POST /api/auth/register；服务端校验为准，前端只做即时提示
// 依赖：无（原生 fetch；会话由后端 httpOnly Cookie 维护）
// ============================================================
(function () {
  'use strict';

  var LANDING_CLIENT = '/business/flow/order-new.html';
  var USERNAME_RE = /^[A-Za-z0-9_.@-]{4,32}$/;

  var $ = function (id) { return document.getElementById(id); };
  var submitting = false;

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
  function applyRole(role) {
    var isOps = role === 'ops';
    Array.prototype.forEach.call(document.querySelectorAll('.role-tab'), function (tab) {
      var on = tab.dataset.role === role;
      tab.classList.toggle('active', on);
      tab.setAttribute('aria-selected', on ? 'true' : 'false');
    });
    $('registerForm').hidden = isOps;
    $('opsBlock').hidden = !isOps;
    alertBox('');
  }

  /* ---------- 字段校验 ---------- */
  function checkOrg() {
    var v = $('orgName').value.trim();
    var msg = !v ? '请输入企业名称' : (v.length > 64 ? '企业名称不能超过 64 个字符' : '');
    setHint('hintOrg', msg, 'wrapOrg');
    return !msg;
  }

  function checkContact() {
    var v = $('contact').value.trim();
    var msg = !v ? '请输入联系人' : '';
    setHint('hintContact', msg, 'wrapContact');
    return !msg;
  }

  function checkPhone() {
    var v = $('phone').value.trim();
    var msg = !v ? '请输入联系方式' : '';
    setHint('hintPhone', msg, 'wrapPhone');
    return !msg;
  }

  function checkUser() {
    var v = $('username').value.trim();
    var msg = !v ? '请输入登录账号'
      : (!USERNAME_RE.test(v) ? '账号需 4-32 位，可用字母、数字及 _ . @ -' : '');
    setHint('hintUser', msg, 'wrapUser');
    if (!msg) setHint('hintUser', '该账号用于客户端登录，注册后不可修改');
    return !msg;
  }

  function checkPass() {
    var v = $('password').value;
    var msg = !v ? '请输入密码'
      : (v.length < 8 ? '密码至少 8 位'
        : (v.length > 64 ? '密码不能超过 64 位'
          : (!/[A-Za-z]/.test(v) || !/\d/.test(v) ? '密码需同时包含字母和数字' : '')));
    setHint('hintPass', msg, 'wrapPass');
    return !msg;
  }

  function checkPass2() {
    var v = $('password2').value;
    var msg = !v ? '请再次输入密码' : (v !== $('password').value ? '两次输入的密码不一致' : '');
    setHint('hintPass2', msg, 'wrapPass2');
    return !msg;
  }

  /* ---------- 提交 ---------- */
  function submit(e) {
    if (e) e.preventDefault();
    if (submitting) return;

    var checks = [checkOrg(), checkContact(), checkPhone(), checkUser(), checkPass(), checkPass2()];
    if (!$('agree').checked) {
      alertBox('请先阅读并勾选同意平台数据使用协议');
      checks.push(false);
    } else {
      alertBox('');
    }
    if (checks.indexOf(false) !== -1) return;

    submitting = true;
    var btn = $('btnRegister');
    btn.disabled = true;
    btn.textContent = '注册中…';

    fetch('/api/auth/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify({
        username: $('username').value.trim(),
        password: $('password').value,
        orgName: $('orgName').value.trim(),
        creditCode: $('creditCode').value.trim(),
        contact: $('contact').value.trim(),
        phone: $('phone').value.trim()
      })
    }).then(function (resp) {
      return resp.json().catch(function () { return {}; }).then(function (body) {
        if (!resp.ok || !body.ok) {
          var err = new Error((body.error && body.error.message) || '注册失败，请稍后重试');
          err.code = body.error && body.error.code;
          throw err;
        }
        return body.data.user;
      });
    }).then(function (user) {
      try { localStorage.setItem('hz_last_username', user.username); } catch (err) { /* 忽略存储异常 */ }
      // 注册即登录：直接进入客户端落地页
      location.replace(LANDING_CLIENT);
    }).catch(function (err) {
      if (err.code === 'USER_EXISTS') {
        setHint('hintUser', err.message, 'wrapUser');
        $('username').focus();
      } else {
        alertBox(err.message || '网络异常，请检查本地服务器是否已启动');
      }
      submitting = false;
      btn.disabled = false;
      btn.textContent = '注册并登录';
    });
  }

  /* ---------- 初始化 ---------- */
  function init() {
    $('roleTabs').addEventListener('click', function (e) {
      var tab = e.target.closest('.role-tab');
      if (tab) applyRole(tab.dataset.role);
    });
    $('registerForm').addEventListener('submit', submit);

    $('orgName').addEventListener('blur', checkOrg);
    $('contact').addEventListener('blur', checkContact);
    $('phone').addEventListener('blur', checkPhone);
    $('username').addEventListener('blur', checkUser);
    $('password').addEventListener('blur', checkPass);
    $('password2').addEventListener('blur', checkPass2);

    $('orgName').focus();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
