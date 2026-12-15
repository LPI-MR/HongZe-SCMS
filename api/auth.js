// ============================================================================
// HongZe-SCMS · 账号鉴权（登录 / 注册 / 登出 / 当前用户）
// ----------------------------------------------------------------------------
// 路由（由 api/router.js 在通用资源分发之前挂载）：
//   POST /api/auth/login     { username, password, role }  role: client | ops
//   POST /api/auth/register  { username, password, orgName, creditCode, contact, phone }
//   POST /api/auth/logout
//   GET  /api/auth/me
// 响应封套与通用 API 一致：{ ok:true, data } / { ok:false, error:{ message, code } }
//
// 账号策略（与产品确认）：
//   - 客户端 client 开放自助注册，注册即生效（role 由服务端固定为 client）
//   - 运营端 ops 不开放注册，仅由管理员/迁移脚本创建（初始 admin 见 V010）
//   - 会话：随机 token 存 auth.session，httpOnly Cookie hz_session 传递，7 天过期
//   - 密码：scrypt(N=16384,r=8,p=1) 派生 64 字节 + 随机 salt，禁止明文落库
// ============================================================================
'use strict';

const crypto = require('crypto');
const db = require('./db');

const COOKIE_NAME = 'hz_session';
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;   // 7 天
const SCRYPT = { N: 16384, r: 8, p: 1, keylen: 64 };

const USERNAME_RE = /^[A-Za-z0-9_.@-]{4,32}$/;
const PASSWORD_MIN = 8;

// ===== 响应辅助（支持 Set-Cookie） =====
function sendJson(res, code, obj, cookies) {
  res.statusCode = code;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  if (cookies && cookies.length) res.setHeader('Set-Cookie', cookies);
  res.end(JSON.stringify(obj));
}
function ok(res, data, cookies) { sendJson(res, 200, { ok: true, data }, cookies); }
function fail(res, status, message, code) {
  sendJson(res, status, { ok: false, error: { message, code: code || 'ERROR' } });
}

// ===== 密码哈希 =====
function hashPassword(plain) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(plain, salt, SCRYPT.keylen,
    { N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p }).toString('hex');
  return ['scrypt', SCRYPT.N, SCRYPT.r, SCRYPT.p, salt, hash].join('$');
}

function verifyPassword(plain, stored) {
  try {
    const p = String(stored || '').split('$');
    if (p.length !== 6 || p[0] !== 'scrypt') return false;
    const hash = crypto.scryptSync(plain, p[4], p[5].length / 2,
      { N: Number(p[1]), r: Number(p[2]), p: Number(p[3]) });
    const want = Buffer.from(p[5], 'hex');
    return hash.length === want.length && crypto.timingSafeEqual(hash, want);
  } catch (e) {
    return false;
  }
}

// ===== Cookie =====
function parseCookies(req) {
  const raw = req.headers.cookie || '';
  const out = {};
  raw.split(';').forEach(part => {
    const i = part.indexOf('=');
    if (i === -1) return;
    const k = part.slice(0, i).trim();
    if (k) out[k] = decodeURIComponent(part.slice(i + 1).trim());
  });
  return out;
}

function sessionCookie(token, maxAgeSec) {
  return COOKIE_NAME + '=' + token + '; Path=/; HttpOnly; SameSite=Lax; Max-Age=' + maxAgeSec;
}

// ===== 入参校验 =====
function str(v, max) { return String(v == null ? '' : v).trim().slice(0, max || 128); }

function checkUsername(v) {
  if (!v) return '请输入登录账号';
  if (!USERNAME_RE.test(v)) return '账号需 4-32 位，可用字母、数字及 _ . @ -';
  return '';
}

function checkPassword(v) {
  if (!v) return '请输入登录密码';
  if (v.length < PASSWORD_MIN) return '密码至少 ' + PASSWORD_MIN + ' 位';
  if (v.length > 64) return '密码不能超过 64 位';
  if (!/[A-Za-z]/.test(v) || !/\d/.test(v)) return '密码需同时包含字母和数字';
  return '';
}

function checkRequired(v, label, max) {
  if (!v) return '请输入' + label;
  if (v.length > (max || 64)) return label + '不能超过 ' + (max || 64) + ' 个字符';
  return '';
}

// ===== 行 → 前端用户对象 =====
function toUser(row) {
  return {
    id: row.id,
    username: row.username,
    role: row.role,
    displayName: row.display_name || row.username,
    orgName: row.org_name || '',
    creditCode: row.credit_code || '',
    contact: row.contact || '',
    phone: row.phone || '',
    mustChangePassword: row.must_change_password === true,
    lastLoginAt: row.last_login_at ? new Date(row.last_login_at).getTime() : null
  };
}

// ===== 会话创建 =====
async function createSession(q, accountId, req) {
  const token = crypto.randomBytes(32).toString('hex');
  const expiresAt = new Date(Date.now() + SESSION_TTL_MS);
  await q('DELETE FROM auth.session WHERE expires_at < now()');
  await q('INSERT INTO auth.session (token, account_id, expires_at, user_agent) VALUES ($1,$2,$3,$4)',
    [token, accountId, expiresAt, str(req.headers['user-agent'], 200)]);
  return token;
}

// ===== POST /api/auth/login =====
async function login(req, res, body) {
  const b = body || {};
  const username = str(b.username, 32);
  const password = String(b.password == null ? '' : b.password);
  const role = b.role === 'ops' ? 'ops' : b.role === 'client' ? 'client' : '';

  if (!username || !password) return fail(res, 400, '请输入账号和密码', 'EMPTY');
  if (!role) return fail(res, 400, '请选择登录身份（客户端 / 运营端）', 'BAD_ROLE');

  const acct = await db.tx(async q => {
    const r = await q('SELECT * FROM auth.account WHERE lower(username) = lower($1)', [username]);
    return r.rows[0] || null;
  });

  // 账号不存在 / 身份不符 / 密码错误统一文案，避免探测账号是否存在
  if (!acct || !verifyPassword(password, acct.password_hash)) {
    return fail(res, 401, '账号或密码错误', 'BAD_CREDENTIALS');
  }
  if (acct.role !== role) {
    return fail(res, 401, role === 'ops' ? '该账号不是运营端账号，请切换到「客户端」登录' : '该账号不是客户端账号，请切换到「运营端」登录', 'ROLE_MISMATCH');
  }
  if (acct.status !== 'active') return fail(res, 403, '账号已停用，请联系平台管理员', 'DISABLED');

  const token = await db.tx(async q => {
    await q('UPDATE auth.account SET last_login_at = now(), updated_at = now() WHERE id = $1', [acct.id]);
    return createSession(q, acct.id, req);
  });

  acct.last_login_at = new Date();
  return ok(res, { user: toUser(acct) }, [sessionCookie(token, Math.floor(SESSION_TTL_MS / 1000))]);
}

// ===== POST /api/auth/register（仅客户端自助注册） =====
async function register(req, res, body) {
  const b = body || {};
  const username = str(b.username, 32);
  const password = String(b.password == null ? '' : b.password);
  const orgName = str(b.orgName, 64);
  const creditCode = str(b.creditCode, 32).toUpperCase();
  const contact = str(b.contact, 32);
  const phone = str(b.phone, 32);

  const errors = [];
  const eUser = checkUsername(username); if (eUser) errors.push(eUser);
  const ePass = checkPassword(password); if (ePass) errors.push(ePass);
  const eOrg = checkRequired(orgName, '企业名称', 64); if (eOrg) errors.push(eOrg);
  const eContact = checkRequired(contact, '联系人', 32); if (eContact) errors.push(eContact);
  const ePhone = checkRequired(phone, '联系方式', 32); if (ePhone) errors.push(ePhone);
  if (errors.length) return fail(res, 400, errors[0], 'INVALID');

  const result = await db.tx(async q => {
    const dup = await q('SELECT 1 FROM auth.account WHERE lower(username) = lower($1)', [username]);
    if (dup.rowCount) return { dup: true };

    const id = 'acc_' + crypto.randomBytes(8).toString('hex');
    const hash = hashPassword(password);
    const r = await q(
      `INSERT INTO auth.account (id, username, password_hash, role, display_name, org_name, credit_code, contact, phone, status)
       VALUES ($1,$2,$3,'client',$4,$4,$5,$6,$7,'active') RETURNING *`,
      [id, username, hash, orgName, creditCode || null, contact, phone]);
    const token = await createSession(q, id, req);
    return { row: r.rows[0], token: token };
  });

  if (result.dup) return fail(res, 409, '该登录账号已被注册，请更换或直接登录', 'USER_EXISTS');

  return ok(res, { user: toUser(result.row) },
    [sessionCookie(result.token, Math.floor(SESSION_TTL_MS / 1000))]);
}

// ===== POST /api/auth/logout =====
async function logout(req, res) {
  const token = parseCookies(req)[COOKIE_NAME];
  if (token) {
    await db.tx(q => q('DELETE FROM auth.session WHERE token = $1', [token]));
  }
  return ok(res, { loggedOut: true }, [sessionCookie('', 0)]);
}

// ===== 会话校验（供路由层与 /api/auth/me 共用） =====
async function sessionUser(req) {
  const token = parseCookies(req)[COOKIE_NAME];
  if (!token) return null;
  const row = await db.tx(async q => {
    const r = await q(
      `SELECT a.* FROM auth.session s
         JOIN auth.account a ON a.id = s.account_id
        WHERE s.token = $1 AND s.expires_at > now()`, [token]);
    return r.rows[0] || null;
  });
  if (!row || row.status !== 'active') return null;
  return row;
}

// ===== GET /api/auth/me =====
async function me(req, res) {
  const token = parseCookies(req)[COOKIE_NAME];
  if (!token) return fail(res, 401, '未登录', 'UNAUTHENTICATED');

  const row = await sessionUser(req);
  if (!row) return fail(res, 401, '登录已过期，请重新登录', 'SESSION_EXPIRED');
  return ok(res, { user: toUser(row) });
}

module.exports = { login, register, logout, me, sessionUser, hashPassword, verifyPassword };
