-- ============================================================================
-- V010 · 账号与登录会话（auth.account / auth.session）
-- ----------------------------------------------------------------------------
-- 背景：系统原无账号体系，任何人访问 / 均可读写业务数据。本次建立双端账号：
--   role=client  客户端（企业用户，可自助注册，页面访问受 ACL 限制）
--   role=ops     运营端（平台管理员，仅由管理员/迁移脚本创建，可访问全部模块）
-- 密码存储：scrypt(N=16384,r=8,p=1) 派生 64 字节，格式 scrypt$N$r$p$salt$hash
-- 会话：登录成功写入 auth.session（32 字节随机 token），由 httpOnly Cookie
--       hz_session 携带，7 天过期；登出删除该行。
-- 初始账号：admin / Hz@123456（运营端超管，标志 must_change_password=true，
--           首次登录请立即修改密码）。生产部署前必须更换。
-- ============================================================================

CREATE SCHEMA IF NOT EXISTS auth;

CREATE TABLE IF NOT EXISTS auth.account (
  id                   text        PRIMARY KEY,
  username             text        NOT NULL UNIQUE,        -- 登录账号（手机号 / 工号 / 邮箱前缀）
  password_hash        text        NOT NULL,               -- scrypt$N$r$p$salt$hash
  role                 text        NOT NULL CHECK (role IN ('client', 'ops')),
  display_name         text,                               -- 显示名（客户端=企业简称，运营端=姓名）
  org_name             text,                               -- 客户端企业全称
  credit_code          text,                               -- 统一社会信用代码（客户端）
  contact              text,                               -- 联系人
  phone                text,                               -- 联系方式
  status               text        NOT NULL DEFAULT 'active'
                                   CHECK (status IN ('active', 'disabled')),
  must_change_password boolean     NOT NULL DEFAULT false,
  last_login_at        timestamptz,
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS auth.session (
  token       text        PRIMARY KEY,                     -- 32 字节随机串（hex，64 字符）
  account_id  text        NOT NULL REFERENCES auth.account(id) ON DELETE CASCADE,
  created_at  timestamptz NOT NULL DEFAULT now(),
  expires_at  timestamptz NOT NULL,
  user_agent  text
);

CREATE INDEX IF NOT EXISTS idx_auth_session_account ON auth.session (account_id);
CREATE INDEX IF NOT EXISTS idx_auth_session_expires ON auth.session (expires_at);

COMMENT ON TABLE  auth.account IS '平台账号：客户端（client，企业自助注册）/ 运营端（ops，平台管理员）';
COMMENT ON COLUMN auth.account.password_hash IS 'scrypt$N$r$p$salt$hash，salt 与 hash 均为 hex；不存明文密码';
COMMENT ON TABLE  auth.session IS '登录会话：Cookie hz_session 对应的服务端会话行，登出即删除';

-- ---- 初始运营端超管（密码 Hz@123456，首次登录请修改）----
INSERT INTO auth.account (id, username, password_hash, role, display_name, status, must_change_password)
VALUES (
  'acc_ops_admin',
  'admin',
  'scrypt$16384$8$1$8eb659115bb057abf179ca50d7217990$66df59409689d1716985decb1e271b6121db55f6b53913b8ff3c5a038670f11c648ea246aff056a45e5d9988e7ba6b426183b832de05391b427f595f78c3ea57',
  'ops',
  '平台管理员',
  'active',
  true
)
ON CONFLICT (username) DO NOTHING;
