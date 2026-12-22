// ============================================================================
// HongZe-SCMS · 财务发票上传（finance.invoice_file）
// ----------------------------------------------------------------------------
// 路由（由 api/router.js 在会话校验之后分发，仅运营端可操作）：
//   GET    /api/finance/invoices          已上传发票档案列表
//   POST   /api/finance/invoices          上传发票（multipart/form-data）
//   GET    /api/finance/invoices/:id/file 预览 / 下载发票原件（?download=1 附件下载）
//   DELETE /api/finance/invoices/:id      删除档案与落盘文件
//
// 上传字段：invoice_no 发票号码、order_code 关联订单（必填）、direction 方向、
//           kind 种类、counterparty 购方/销方、amount 不含税金额、tax_rate 税率、
//           issue_date 开票日期、remark 备注、file 发票原件（PDF / JPG / PNG，≤10MB）
// 存储：uploads/finance-invoices/<id><ext>，DB 只存相对路径，避免绝对路径迁移失效。
// 安全：扩展名 + 文件头双重校验；下载走鉴权接口，不暴露静态目录直链。
// ============================================================================
'use strict';

const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const crypto = require('crypto');
const db = require('./db');

const ROOT = path.resolve(__dirname, '..');
const UPLOAD_DIR = path.join(ROOT, 'uploads', 'finance-invoices');
const MAX_FILE = 10 * 1024 * 1024;        // 单文件 10MB
const MAX_TOTAL = 12 * 1024 * 1024;       // 整个请求体上限（含表单字段）
const MAX_FIELD = 200;

const ALLOWED = {
  '.pdf': { mime: 'application/pdf', magic: buf => buf.slice(0, 4).toString('latin1') === '%PDF' },
  '.png': { mime: 'image/png', magic: buf => buf.length > 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47 },
  '.jpg': { mime: 'image/jpeg', magic: buf => buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff },
  '.jpeg': { mime: 'image/jpeg', magic: buf => buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff }
};

// ===== 响应辅助 =====
function sendJson(res, code, obj) {
  res.statusCode = code;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(obj));
}
function ok(res, data) { sendJson(res, 200, { ok: true, data: data }); }
function fail(res, status, message, code) {
  sendJson(res, status, { ok: false, error: { message: message, code: code || 'ERROR' } });
}

function round2(n) { return Math.round((Number(n) || 0) * 100) / 100; }

function dateStr(v) {
  if (!v) return '';
  if (v instanceof Date) {
    const p = n => String(n).padStart(2, '0');
    return v.getFullYear() + '-' + p(v.getMonth() + 1) + '-' + p(v.getDate());
  }
  return String(v).slice(0, 10);
}

// 行 → 前端对象（金额转 Number，附带预览地址）
function toObj(row) {
  return {
    id: row.id,
    invoice_no: row.invoice_no,
    direction: row.direction,
    kind: row.kind || '',
    counterparty: row.counterparty || '',
    order_code: row.order_code || '',
    order_id: row.order_id || '',
    amount: Number(row.amount) || 0,
    tax_rate: Number(row.tax_rate) || 0,
    tax_amount: Number(row.tax_amount) || 0,
    total_amount: Number(row.total_amount) || 0,
    issue_date: dateStr(row.issue_date),
    file_name: row.file_name,
    file_url: '/api/finance/invoices/' + row.id + '/file',
    file_size: Number(row.file_size) || 0,
    mime_type: row.mime_type || '',
    uploader: row.uploader || '',
    remark: row.remark || '',
    created_at: row.created_at instanceof Date ? row.created_at.toISOString() : row.created_at
  };
}

// ===== 列表 =====
async function list(q) {
  const r = await q(
    `SELECT * FROM finance.invoice_file
      ORDER BY created_at DESC, id DESC`);
  return r.rows.map(toObj);
}

// ===== multipart/form-data 解析（零依赖） =====
function readRaw(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', c => {
      size += c.length;
      if (size > MAX_TOTAL) {
        reject(Object.assign(new Error('上传内容超过 ' + (MAX_TOTAL / 1024 / 1024) + 'MB 限制'), { code: 'TOO_LARGE' }));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function parseMultipart(buf, boundary) {
  const delimiter = Buffer.from('--' + boundary);
  const fields = {};
  let file = null;

  let cursor = buf.indexOf(delimiter);
  if (cursor === -1) throw Object.assign(new Error('上传格式错误：未找到分段边界'), { code: 'BAD_MULTIPART' });

  while (cursor !== -1) {
    let p = cursor + delimiter.length;
    if (buf.slice(p, p + 2).toString('latin1') === '--') break;   // 结束标记 --boundary--
    if (buf.slice(p, p + 2).toString('latin1') === '\r\n') p += 2;

    const next = buf.indexOf(delimiter, p);
    if (next === -1) break;
    let end = next;
    if (buf.slice(end - 2, end).toString('latin1') === '\r\n') end -= 2;

    const part = buf.slice(p, end);
    const split = part.indexOf('\r\n\r\n');
    if (split !== -1) {
      const header = part.slice(0, split).toString('utf8');
      const content = part.slice(split + 4);
      const nameMatch = /;\s*name="([^"]*)"/i.exec(header);
      const fileMatch = /;\s*filename="([^"]*)"/i.exec(header);
      const typeMatch = /^\s*Content-Type:\s*([^\r\n]+)/im.exec(header);
      if (nameMatch) {
        if (fileMatch) {
          if (fileMatch[1]) {
            file = {
              field: nameMatch[1],
              filename: fileMatch[1],
              contentType: typeMatch ? typeMatch[1].trim() : 'application/octet-stream',
              data: content
            };
          }
        } else {
          fields[nameMatch[1]] = content.toString('utf8').trim().slice(0, MAX_FIELD);
        }
      }
    }
    cursor = next;
  }

  return { fields: fields, file: file };
}

// ===== 上传 =====
async function upload(req, res) {
  const ctype = String(req.headers['content-type'] || '');
  const boundaryMatch = /boundary=(?:"([^"]+)"|([^;]+))/i.exec(ctype);
  if (ctype.indexOf('multipart/form-data') !== 0 || !boundaryMatch) {
    return fail(res, 400, '请使用 multipart/form-data 上传发票文件', 'BAD_CONTENT_TYPE');
  }

  let parsed;
  try {
    parsed = parseMultipart(await readRaw(req), boundaryMatch[1] || boundaryMatch[2]);
  } catch (e) {
    if (e.code === 'TOO_LARGE') return fail(res, 413, e.message, e.code);
    return fail(res, 400, e.message, e.code || 'BAD_MULTIPART');
  }

  const f = parsed.fields;
  const file = parsed.file;

  // --- 字段校验 ---
  const invoiceNo = String(f.invoice_no || '').trim();
  const orderCode = String(f.order_code || '').trim();
  const direction = f.direction === '进项' ? '进项' : '销项';
  const kind = String(f.kind || '增值税专用发票').trim().slice(0, 40);
  const counterparty = String(f.counterparty || '').trim().slice(0, 80);
  const amount = round2(f.amount);
  const taxRate = Number(f.tax_rate);
  const issueDate = String(f.issue_date || '').trim();
  const remark = String(f.remark || '').trim().slice(0, 200);

  if (!/^[A-Za-z0-9-]{4,40}$/.test(invoiceNo)) {
    return fail(res, 400, '发票号码需为 4-40 位字母、数字或连字符', 'BAD_INVOICE_NO');
  }
  if (!orderCode) return fail(res, 400, '请选择关联订单', 'NO_ORDER');
  if (!(amount > 0)) return fail(res, 400, '不含税金额需大于 0', 'BAD_AMOUNT');
  if (!isFinite(taxRate) || taxRate < 0 || taxRate > 100) {
    return fail(res, 400, '税率需在 0-100 之间', 'BAD_TAX_RATE');
  }
  if (issueDate && !/^\d{4}-\d{2}-\d{2}$/.test(issueDate)) {
    return fail(res, 400, '开票日期格式应为 YYYY-MM-DD', 'BAD_DATE');
  }
  if (!file) return fail(res, 400, '请选择要上传的发票文件', 'NO_FILE');

  // --- 文件校验：扩展名 + 大小 + 文件头 ---
  const ext = path.extname(file.filename || '').toLowerCase();
  const conf = ALLOWED[ext];
  if (!conf) return fail(res, 400, '仅支持 PDF、JPG、PNG 格式的发票文件', 'BAD_FILE_TYPE');
  if (!file.data.length) return fail(res, 400, '上传的发票文件为空', 'EMPTY_FILE');
  if (file.data.length > MAX_FILE) {
    return fail(res, 413, '发票文件不能超过 ' + (MAX_FILE / 1024 / 1024) + 'MB', 'TOO_LARGE');
  }
  if (!conf.magic(file.data)) {
    return fail(res, 400, '文件内容与扩展名不符，请上传真实的发票文件', 'BAD_FILE_CONTENT');
  }

  // --- 订单必须存在：同时回填订单主键与购方（未手填时）---
  const orderRow = await db.tx(q => q(
    `SELECT id, order_code, customer FROM trade.order_ledger WHERE order_code = $1`,
    [orderCode]));
  if (!orderRow.rowCount) {
    return fail(res, 400, '关联订单不存在：' + orderCode, 'ORDER_NOT_FOUND');
  }
  const order = orderRow.rows[0];

  const id = 'inv_' + Date.now().toString(36) + crypto.randomBytes(4).toString('hex');
  const relPath = path.join('uploads', 'finance-invoices', id + ext).replace(/\\/g, '/');
  const absPath = path.join(ROOT, relPath);

  await fsp.mkdir(UPLOAD_DIR, { recursive: true });
  await fsp.writeFile(absPath, file.data);

  const tax = round2(amount * taxRate / 100);
  const total = round2(amount + tax);
  const uploader = (req.hzUser && (req.hzUser.display_name || req.hzUser.username)) || '';

  try {
    const r = await db.tx(q => q(
      `INSERT INTO finance.invoice_file
         (id, invoice_no, direction, kind, counterparty, order_code, order_id,
          amount, tax_rate, tax_amount, total_amount, issue_date,
          file_name, file_path, file_size, mime_type, uploader, remark)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18)
       RETURNING *`,
      [id, invoiceNo, direction, kind, counterparty || order.customer || '', orderCode, order.id,
       String(amount), String(taxRate), String(tax), String(total), issueDate || null,
       file.filename, relPath, file.data.length, conf.mime, uploader, remark]));
    return ok(res, toObj(r.rows[0]));
  } catch (e) {
    // 入库失败时清理已落盘文件，避免产生无主附件
    try { await fsp.unlink(absPath); } catch (_) { /* 忽略 */ }
    throw e;
  }
}

// ===== 预览 / 下载 =====
async function sendFile(req, res, id, search) {
  const r = await db.tx(q => q('SELECT * FROM finance.invoice_file WHERE id = $1', [id]));
  if (!r.rowCount) return fail(res, 404, '发票档案不存在', 'NOT_FOUND');

  const row = r.rows[0];
  const absPath = path.resolve(ROOT, row.file_path);
  // 路径穿越兜底：只允许读取 uploads/finance-invoices 下的文件
  if (absPath.indexOf(UPLOAD_DIR + path.sep) !== 0) {
    return fail(res, 400, '附件路径非法', 'BAD_PATH');
  }
  if (!fs.existsSync(absPath)) return fail(res, 404, '发票文件已丢失，请重新上传', 'FILE_MISSING');

  const download = /(?:^|&)download=1(?:&|$)/.test(search || '');
  const name = row.file_name || path.basename(absPath);

  res.statusCode = 200;
  res.setHeader('Content-Type', row.mime_type || 'application/octet-stream');
  res.setHeader('Content-Length', String(fs.statSync(absPath).size));
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('Content-Disposition',
    (download ? 'attachment' : 'inline') + "; filename*=UTF-8''" + encodeURIComponent(name));

  const stream = fs.createReadStream(absPath);
  stream.on('error', () => { try { res.end(); } catch (_) { /* 忽略 */ } });
  stream.pipe(res);
}

// ===== 删除 =====
async function remove(id) {
  const row = await db.tx(async q => {
    const r = await q('SELECT * FROM finance.invoice_file WHERE id = $1', [id]);
    if (!r.rowCount) return null;
    await q('DELETE FROM finance.invoice_file WHERE id = $1', [id]);
    return r.rows[0];
  });
  if (!row) return null;
  try {
    const absPath = path.resolve(ROOT, row.file_path);
    if (absPath.indexOf(UPLOAD_DIR + path.sep) === 0) await fsp.unlink(absPath);
  } catch (_) { /* 文件已不存在时不影响删除记录 */ }
  return { id: id, deleted: true };
}

module.exports = { list, upload, sendFile, remove };
