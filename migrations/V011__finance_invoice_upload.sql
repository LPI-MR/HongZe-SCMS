-- ============================================================================
-- V011 · 财务发票上传档案（finance.invoice_file）
-- ----------------------------------------------------------------------------
-- 背景：财务 / 发票管理原只有台账（金额、状态），没有发票原件。
-- 本次新增「发票上传接口」，上传的电子发票（PDF / JPG / PNG）落盘到
-- uploads/finance-invoices/，元数据入库并与订单台账关联：
--   order_code  关联订单编号（业务口径，可按订单检索 / 核对）
--   order_id    关联订单主键（可空，订单删除后档案仍保留）
--   file_path   相对项目根目录的存储路径
-- 金额口径：amount 不含税金额，tax_amount = amount × tax_rate，
--           total_amount = amount + tax_amount（由接口计算后落库）
-- ============================================================================

CREATE SCHEMA IF NOT EXISTS finance;

CREATE TABLE IF NOT EXISTS finance.invoice_file (
  id            text          PRIMARY KEY,
  invoice_no    text          NOT NULL,
  direction     text          NOT NULL DEFAULT '销项'
                                CHECK (direction IN ('销项', '进项')),
  kind          text,
  counterparty  text,
  order_code    text,
  order_id      text,
  amount        numeric(18,2) NOT NULL DEFAULT 0,
  tax_rate      numeric(6,2)  NOT NULL DEFAULT 0,
  tax_amount    numeric(18,2) NOT NULL DEFAULT 0,
  total_amount  numeric(18,2) NOT NULL DEFAULT 0,
  issue_date    date,
  file_name     text          NOT NULL,
  file_path     text          NOT NULL,
  file_size     bigint        NOT NULL DEFAULT 0,
  mime_type     text,
  uploader      text,
  remark        text,
  created_at    timestamptz   NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_finance_invoice_file_order
  ON finance.invoice_file (order_code);
CREATE INDEX IF NOT EXISTS idx_finance_invoice_file_created
  ON finance.invoice_file (created_at DESC);

COMMENT ON TABLE  finance.invoice_file IS '发票上传档案：电子发票原件 + 订单关联 + 价税分离金额';
COMMENT ON COLUMN finance.invoice_file.order_code IS '关联订单编号（trade.order_ledger.order_code）';
COMMENT ON COLUMN finance.invoice_file.file_path IS '相对项目根目录的落盘路径，如 uploads/finance-invoices/xxx.pdf';
