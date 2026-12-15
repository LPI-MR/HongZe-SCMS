-- V010 回滚：删除账号体系（会话表随 account 级联删除）
DROP TABLE IF EXISTS auth.session;
DROP TABLE IF EXISTS auth.account;
DROP SCHEMA IF EXISTS auth;
