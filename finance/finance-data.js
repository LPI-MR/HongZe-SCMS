// ===== 财务管理模块数据层 =====
// 与 business/business-data.js 同一思路：演示数据落 localStorage，首次访问写入种子，
// 之后的登记收付款、开票、作废、对账均持久化在本机浏览器。
// 口径约定：
//  - 应收 / 应付台账为主数据（结算编号 FR… / FP…）；
//  - 收付款流水是资金事实，已收 / 已付金额由流水按「关联单据」汇总派生，避免两处数字打架；
//  - 发票按开票金额（不含税）与税率计算税额，价税合计由前端派生。
// 该层不依赖后端接口，后续接 PostgreSQL 时只需替换本文件的读写实现。
window.HZFinanceData = (function () {
  'use strict';

  // localStorage 键（带版本号，便于演示数据升级）
  const LS = {
    recv: 'hz_finance_receivables_v1',
    pay: 'hz_finance_payables_v1',
    invoice: 'hz_finance_invoices_v1',
    payment: 'hz_finance_payments_v1'
  };

  // 发票税率档位（%）：运输服务 9 / 物流辅助 6 / 小规模 3 / 货物采购 13
  const TAX_RATES = [9, 6, 3, 13];

  // ===== 演示种子：应收结算（12 笔，客户与订单编号对齐业务台账） =====
  const SEED_RECV = [
    { id: 'fr-01', code: 'FR20260901001', customer: '武安市鑫源矿业有限公司', order_code: 'HZ202608150001', contract_code: 'HZ-2026-001', cargo: '超特粉', qty: 175000, unit_price: 62, amount: 10850000, bill_date: '2026-09-01', due_date: '2026-10-01', owner: '张晖', remark: '首期货款结算（50%）' },
    { id: 'fr-02', code: 'FR20260905001', customer: '武安市鑫源矿业有限公司', order_code: 'HZ202608300001', contract_code: 'HZ-2026-001', cargo: 'PB粉', qty: 170000, unit_price: 62, amount: 10540000, bill_date: '2026-09-05', due_date: '2026-10-05', owner: '张晖', remark: '到港验收合格后结算' },
    { id: 'fr-03', code: 'FR20260920001', customer: '武安市鑫源矿业有限公司', order_code: 'HZ202609140001', contract_code: 'HZ-2026-001', cargo: '纽曼粉', qty: 180000, unit_price: 62, amount: 11160000, bill_date: '2026-09-20', due_date: '2026-10-20', owner: '李静', remark: '' },
    { id: 'fr-04', code: 'FR20260920002', customer: '武安市鑫源矿业有限公司', order_code: 'HZ202609140002', contract_code: 'HZ-2026-001', cargo: '卡拉加斯粉', qty: 300000, unit_price: 65, amount: 19500000, bill_date: '2026-09-20', due_date: '2026-10-20', owner: '李静', remark: '高品位粉矿，含港杂费' },
    { id: 'fr-05', code: 'FR20261020001', customer: '河北新金钢铁有限公司', order_code: 'HZ202610140001', contract_code: 'HZ-2026-002', cargo: '钢坯', qty: 35000, unit_price: 240, amount: 8400000, bill_date: '2026-10-20', due_date: '2026-11-20', owner: '王磊', remark: '' },
    { id: 'fr-06', code: 'FR20261020002', customer: '河北新金钢铁有限公司', order_code: 'HZ202610140002', contract_code: 'HZ-2026-002', cargo: '钢坯', qty: 40000, unit_price: 240, amount: 9600000, bill_date: '2026-10-20', due_date: '2026-11-20', owner: '王磊', remark: '' },
    { id: 'fr-07', code: 'FR20261025001', customer: '河北陆港保税物流有限公司', order_code: 'HZ202610140003', contract_code: 'HZ-2026-004', cargo: '港口仓储服务', qty: 50000, unit_price: 30.4, amount: 1520000, bill_date: '2026-10-25', due_date: '2026-11-25', owner: '赵敏', remark: '保税区仓储中转服务费' },
    { id: 'fr-08', code: 'FR20261105001', customer: '河北新金钢铁有限公司', order_code: 'HZ202611100001', contract_code: 'HZ-2026-002', cargo: '钢坯', qty: 20000, unit_price: 240, amount: 4800000, bill_date: '2026-11-05', due_date: '2026-12-05', owner: '王磊', remark: '合同尾批' },
    { id: 'fr-09', code: 'FR20261031001', customer: '武安市鑫源矿业有限公司', order_code: 'HZ202609140002', contract_code: 'HZ-2026-001', cargo: '卡拉加斯粉', qty: 150000, unit_price: 65, amount: 9750000, bill_date: '2026-10-31', due_date: '2026-11-30', owner: '李静', remark: '第二期结算（50%）' },
    { id: 'fr-10', code: 'FR20261031002', customer: '武安市鑫源矿业有限公司', order_code: 'HZ202608150001', contract_code: 'HZ-2026-001', cargo: '超特粉', qty: 87500, unit_price: 62, amount: 5425000, bill_date: '2026-10-31', due_date: '2026-11-30', owner: '张晖', remark: '第二期结算（50%）' },
    { id: 'fr-11', code: 'FR20261130001', customer: '武安市鑫源矿业有限公司', order_code: 'HZ202608300001', contract_code: 'HZ-2026-001', cargo: 'PB粉', qty: 85000, unit_price: 62, amount: 5270000, bill_date: '2026-11-30', due_date: '2026-12-30', owner: '张晖', remark: '第二期结算（50%）' },
    { id: 'fr-12', code: 'FR20261130002', customer: '河北陆港保税物流有限公司', order_code: 'HZ202610140003', contract_code: 'HZ-2026-004', cargo: '仓储增值服务', qty: 50000, unit_price: 15.2, amount: 760000, bill_date: '2026-11-30', due_date: '2026-12-30', owner: '赵敏', remark: '倒垛 / 苫盖增值服务' }
  ];

  // ===== 演示种子：应付结算（14 笔，分供方对齐铁路 / 港口 / 车队 / 仓储 / 矿山） =====
  const SEED_PAY = [
    { id: 'fp-01', code: 'FP20261015001', category: '铁路运费', supplier: '沧州沧港铁路有限公司', order_code: 'HZ202608150001', qty: 175000, unit_rate: 17.5, amount: 3062500, bill_date: '2026-09-30', due_date: '2026-10-15', owner: '张晖', remark: '邯黄铁路铁运段运费' },
    { id: 'fp-02', code: 'FP20261015002', category: '港口作业费', supplier: '黄骅港', order_code: 'HZ202608150001', qty: 175000, unit_rate: 6.2, amount: 1085000, bill_date: '2026-09-30', due_date: '2026-10-15', owner: '张晖', remark: '卸船 / 堆存 / 装车' },
    { id: 'fp-03', code: 'FP20261020001', category: '汽运费', supplier: '河北中惠供应链管理有限公司', order_code: 'HZ202608150001', qty: 175000, unit_rate: 8.6, amount: 1505000, bill_date: '2026-10-05', due_date: '2026-10-20', owner: '陈曦', remark: '曹庄镇站 → 武安保税区' },
    { id: 'fp-04', code: 'FP20261110001', category: '铁路运费', supplier: '河北建投交通多式联运有限责任公司', order_code: 'HZ202609140002', qty: 300000, unit_rate: 17.2, amount: 5160000, bill_date: '2026-10-25', due_date: '2026-11-10', owner: '李静', remark: '' },
    { id: 'fp-05', code: 'FP20261110002', category: '港口作业费', supplier: '天津港', order_code: 'HZ202609140002', qty: 300000, unit_rate: 6.5, amount: 1950000, bill_date: '2026-10-25', due_date: '2026-11-10', owner: '李静', remark: '' },
    { id: 'fp-06', code: 'FP20261115001', category: '汽运费', supplier: '渤海新合运输车队', order_code: 'HZ202609140002', qty: 300000, unit_rate: 8.8, amount: 2640000, bill_date: '2026-10-31', due_date: '2026-11-15', owner: '陈曦', remark: '' },
    { id: 'fp-07', code: 'FP20261120002', category: '仓储费', supplier: '河北陆港保税物流有限公司', order_code: 'HZ202609140002', qty: 300000, unit_rate: 3.6, amount: 1080000, bill_date: '2026-11-05', due_date: '2026-11-20', owner: '赵敏', remark: '保税区堆存 30 天' },
    { id: 'fp-08', code: 'FP20261120001', category: '铁路运费', supplier: '沧州沧港铁路有限公司', order_code: 'HZ202609140001', qty: 180000, unit_rate: 17.5, amount: 3150000, bill_date: '2026-11-05', due_date: '2026-11-20', owner: '张晖', remark: '' },
    { id: 'fp-09', code: 'FP20261210001', category: '汽运费', supplier: '河北中惠供应链管理有限公司', order_code: 'HZ202610140001', qty: 35000, unit_rate: 9.2, amount: 322000, bill_date: '2026-11-25', due_date: '2026-12-10', owner: '陈曦', remark: '钢材短驳' },
    { id: 'fp-10', code: 'FP20261220001', category: '矿山货款', supplier: '武安市鑫源矿业有限公司', order_code: 'HZ202610140002', qty: 40000, unit_rate: 238, amount: 9520000, bill_date: '2026-11-30', due_date: '2026-12-20', owner: '王磊', remark: '采购货款，验收后付款' },
    { id: 'fp-11', code: 'FP20261125001', category: '港口作业费', supplier: '黄骅港', order_code: 'HZ202609140001', qty: 180000, unit_rate: 6.2, amount: 1116000, bill_date: '2026-11-10', due_date: '2026-11-25', owner: '张晖', remark: '' },
    { id: 'fp-12', code: 'FP20261210002', category: '仓储费', supplier: '河北南洋移山物流有限公司', order_code: 'HZ202610140001', qty: 35000, unit_rate: 3.8, amount: 133000, bill_date: '2026-11-25', due_date: '2026-12-10', owner: '赵敏', remark: '' },
    { id: 'fp-13', code: 'FP20270110001', category: '铁路运费', supplier: '河北建投交通多式联运有限责任公司', order_code: 'HZ202611100001', qty: 20000, unit_rate: 17.6, amount: 352000, bill_date: '2026-12-15', due_date: '2027-01-10', owner: '李静', remark: '合同尾批，跨年结算' },
    { id: 'fp-14', code: 'FP20261205001', category: '汽运费', supplier: '渤海新合运输车队', order_code: 'HZ202609140001', qty: 180000, unit_rate: 8.9, amount: 1602000, bill_date: '2026-11-20', due_date: '2026-12-05', owner: '陈曦', remark: '' }
  ];

  // ===== 演示种子：发票（10 张，销项 / 进项混合，含待开票与已作废） =====
  const SEED_INVOICE = [
    { id: 'fi-01', code: 'IN20261001001', direction: '销项', kind: '增值税专用发票', counterparty: '武安市鑫源矿业有限公司', related_code: 'FR20260901001', amount: 9954128.44, taxRate: 9, issue_date: '2026-10-08', status: '已开票', remark: '' },
    { id: 'fi-02', code: 'IN20261005001', direction: '销项', kind: '增值税专用发票', counterparty: '武安市鑫源矿业有限公司', related_code: 'FR20260905001', amount: 9669724.77, taxRate: 9, issue_date: '2026-10-12', status: '已开票', remark: '' },
    { id: 'fi-03', code: 'IN20261020001', direction: '销项', kind: '增值税专用发票', counterparty: '武安市鑫源矿业有限公司', related_code: 'FR20260920001', amount: 10238532.11, taxRate: 9, issue_date: '', status: '待开票', remark: '待客户确认结算单后开具' },
    { id: 'fi-04', code: 'IN20261020002', direction: '销项', kind: '增值税专用发票', counterparty: '武安市鑫源矿业有限公司', related_code: 'FR20260920002', amount: 17889908.26, taxRate: 9, issue_date: '2026-10-22', status: '已开票', remark: '' },
    { id: 'fi-05', code: 'IN20261120001', direction: '销项', kind: '增值税专用发票', counterparty: '河北新金钢铁有限公司', related_code: 'FR20261020001', amount: 7706422.02, taxRate: 9, issue_date: '2026-11-18', status: '已开票', remark: '' },
    { id: 'fi-06', code: 'IN20261120002', direction: '销项', kind: '增值税专用发票', counterparty: '河北新金钢铁有限公司', related_code: 'FR20261020002', amount: 8807339.45, taxRate: 9, issue_date: '', status: '待开票', remark: '' },
    { id: 'fi-07', code: 'IN20261015001', direction: '进项', kind: '增值税专用发票', counterparty: '沧州沧港铁路有限公司', related_code: 'FP20261015001', amount: 2809633.03, taxRate: 9, issue_date: '2026-10-18', status: '已开票', remark: '铁路运费进项' },
    { id: 'fi-08', code: 'IN20261015002', direction: '进项', kind: '增值税专用发票', counterparty: '黄骅港', related_code: 'FP20261015002', amount: 1023584.91, taxRate: 6, issue_date: '2026-10-18', status: '已开票', remark: '港口作业费进项' },
    { id: 'fi-09', code: 'IN20261020003', direction: '进项', kind: '增值税普通发票', counterparty: '河北中惠供应链管理有限公司', related_code: 'FP20261020001', amount: 1461165.05, taxRate: 3, issue_date: '2026-10-22', status: '已作废', remark: '发票抬头有误，已作废重开' },
    { id: 'fi-10', code: 'IN20261220001', direction: '进项', kind: '增值税专用发票', counterparty: '武安市鑫源矿业有限公司', related_code: 'FP20261220001', amount: 8424778.76, taxRate: 13, issue_date: '', status: '待开票', remark: '采购货款，待供方开具' }
  ];

  // ===== 演示种子：收付款流水（16 笔，与上面单据编号一一对应） =====
  const SEED_PAYMENT = [
    { id: 'pm-01', code: 'RC20261008001', direction: '收款', date: '2026-10-08', amount: 6000000, method: '银行转账', counterparty: '武安市鑫源矿业有限公司', related_code: 'FR20260901001', bank: '招商银行石家庄分行', reconcile: '已对账', operator: '张晖', remark: '首笔回款' },
    { id: 'pm-02', code: 'RC20261112001', direction: '收款', date: '2026-11-12', amount: 4850000, method: '银行承兑汇票', counterparty: '武安市鑫源矿业有限公司', related_code: 'FR20260901001', bank: '中国银行武安支行', reconcile: '已对账', operator: '张晖', remark: '尾款（6 个月银承）' },
    { id: 'pm-03', code: 'RC20261105001', direction: '收款', date: '2026-11-05', amount: 5000000, method: '银行转账', counterparty: '武安市鑫源矿业有限公司', related_code: 'FR20260905001', bank: '招商银行石家庄分行', reconcile: '未对账', operator: '张晖', remark: '' },
    { id: 'pm-04', code: 'RC20261018001', direction: '收款', date: '2026-10-18', amount: 19500000, method: '银行转账', counterparty: '武安市鑫源矿业有限公司', related_code: 'FR20260920002', bank: '中国银行武安支行', reconcile: '已对账', operator: '李静', remark: '全额回款' },
    { id: 'pm-05', code: 'RC20261128001', direction: '收款', date: '2026-11-28', amount: 3000000, method: '银行转账', counterparty: '河北新金钢铁有限公司', related_code: 'FR20261020001', bank: '工商银行邯郸分行', reconcile: '已对账', operator: '王磊', remark: '' },
    { id: 'pm-06', code: 'RC20261210001', direction: '收款', date: '2026-12-10', amount: 2000000, method: '银行转账', counterparty: '武安市鑫源矿业有限公司', related_code: 'FR20261031002', bank: '招商银行石家庄分行', reconcile: '未对账', operator: '张晖', remark: '二期首笔' },
    { id: 'pm-07', code: 'RC20261215001', direction: '收款', date: '2026-12-15', amount: 2000000, method: '电汇', counterparty: '武安市鑫源矿业有限公司', related_code: 'FR20260920001', bank: '中国银行武安支行', reconcile: '未对账', operator: '李静', remark: '客户预付部分货款' },
    { id: 'pm-08', code: 'RC20261212001', direction: '收款', date: '2026-12-12', amount: 500000, method: '银行转账', counterparty: '河北陆港保税物流有限公司', related_code: 'FR20261025001', bank: '建设银行邯郸分行', reconcile: '未对账', operator: '赵敏', remark: '' },
    { id: 'pm-09', code: 'PY20261014001', direction: '付款', date: '2026-10-14', amount: 3062500, method: '银行转账', counterparty: '沧州沧港铁路有限公司', related_code: 'FP20261015001', bank: '工商银行沧州分行', reconcile: '已对账', operator: '张晖', remark: '' },
    { id: 'pm-10', code: 'PY20261014002', direction: '付款', date: '2026-10-14', amount: 1085000, method: '银行转账', counterparty: '黄骅港', related_code: 'FP20261015002', bank: '工商银行沧州分行', reconcile: '已对账', operator: '张晖', remark: '' },
    { id: 'pm-11', code: 'PY20261020001', direction: '付款', date: '2026-10-20', amount: 700000, method: '银行转账', counterparty: '河北中惠供应链管理有限公司', related_code: 'FP20261020001', bank: '农业银行邯郸分行', reconcile: '未对账', operator: '陈曦', remark: '分批支付第一笔' },
    { id: 'pm-12', code: 'PY20261108001', direction: '付款', date: '2026-11-08', amount: 5160000, method: '银行转账', counterparty: '河北建投交通多式联运有限责任公司', related_code: 'FP20261110001', bank: '建设银行石家庄分行', reconcile: '已对账', operator: '李静', remark: '' },
    { id: 'pm-13', code: 'PY20261108002', direction: '付款', date: '2026-11-08', amount: 1950000, method: '银行转账', counterparty: '天津港', related_code: 'FP20261110002', bank: '建设银行石家庄分行', reconcile: '已对账', operator: '李静', remark: '' },
    { id: 'pm-14', code: 'PY20261115001', direction: '付款', date: '2026-11-15', amount: 1500000, method: '银行承兑汇票', counterparty: '渤海新合运输车队', related_code: 'FP20261115001', bank: '中国银行邯郸支行', reconcile: '未对账', operator: '陈曦', remark: '' },
    { id: 'pm-15', code: 'PY20261119001', direction: '付款', date: '2026-11-19', amount: 3150000, method: '银行转账', counterparty: '沧州沧港铁路有限公司', related_code: 'FP20261120001', bank: '工商银行沧州分行', reconcile: '已对账', operator: '张晖', remark: '' },
    { id: 'pm-16', code: 'PY20261210001', direction: '付款', date: '2026-12-10', amount: 5000000, method: '银行转账', counterparty: '武安市鑫源矿业有限公司', related_code: 'FP20261220001', bank: '招商银行石家庄分行', reconcile: '未对账', operator: '王磊', remark: '采购货款首付' }
  ];

  // ===== 存储读写 =====
  function read(key) {
    try {
      const raw = localStorage.getItem(key);
      if (raw) {
        const v = JSON.parse(raw);
        if (Array.isArray(v)) return v;
      }
    } catch (e) { /* 存储不可用 / 数据损坏：回退种子 */ }
    return null;
  }

  function write(key, list) {
    try {
      localStorage.setItem(key, JSON.stringify(list));
      return true;
    } catch (e) {
      return false;
    }
  }

  function round2(n) {
    return Math.round((Number(n) || 0) * 100) / 100;
  }

  // 进程内缓存：保证同一页面内多次读取口径一致
  let cache = null;

  function ensure() {
    if (cache) return cache;
    let recv = read(LS.recv);
    let pay = read(LS.pay);
    let inv = read(LS.invoice);
    let flow = read(LS.payment);

    if (!recv) { recv = SEED_RECV.map(x => Object.assign({}, x)); write(LS.recv, recv); }
    if (!pay) { pay = SEED_PAY.map(x => Object.assign({}, x)); write(LS.pay, pay); }
    if (!inv) { inv = SEED_INVOICE.map(x => Object.assign({}, x)); write(LS.invoice, inv); }
    if (!flow) { flow = SEED_PAYMENT.map(x => Object.assign({}, x)); write(LS.payment, flow); }

    cache = { recv: recv, pay: pay, inv: inv, flow: flow };
    return cache;
  }

  // ===== 工具 =====
  function today() {
    const d = new Date();
    const p = n => String(n).padStart(2, '0');
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate());
  }

  function sumBy(list, direction, code) {
    return list.reduce((s, p) => {
      if (p.direction !== direction || p.related_code !== code) return s;
      return s + (Number(p.amount) || 0);
    }, 0);
  }

  // 已收 / 已付：按关联单据汇总流水
  function receivedOf(code) {
    return sumBy(ensure().flow, '收款', code);
  }

  function paidOf(code) {
    return sumBy(ensure().flow, '付款', code);
  }

  // 单据状态（金额与累计自动判定）
  function recvStatus(amount, received) {
    const a = Number(amount) || 0;
    const r = Number(received) || 0;
    if (a > 0 && r >= a - 0.005) return '已结清';
    if (r > 0) return '部分收款';
    return '未收款';
  }

  function payStatus(amount, paid) {
    const a = Number(amount) || 0;
    const p = Number(paid) || 0;
    if (a > 0 && p >= a - 0.005) return '已付清';
    if (p > 0) return '部分付款';
    return '未付款';
  }

  // 逾期：已过到期日且尚未结清
  function isOverdue(dueDate, settled) {
    if (!dueDate || settled) return false;
    return dueDate < today();
  }

  // 发票金额派生：税额 = 不含税金额 × 税率
  function enrichInvoice(v) {
    const amount = round2(v.amount);
    const rate = Number(v.taxRate) || 0;
    const tax = round2(amount * rate / 100);
    return Object.assign({}, v, { tax: tax, total: round2(amount + tax) });
  }

  // 某单据累计开票金额（价税合计，已作废不计）
  function invoiceTotalOf(code) {
    return ensure().inv.reduce((s, v) => {
      if (v.related_code !== code || v.status === '已作废') return s;
      return s + enrichInvoice(v).total;
    }, 0);
  }

  // 编号生成：前缀 + yyyyMMdd + 3 位流水（同日递增）
  function nextCode(prefix, list, dateStr) {
    const d = (dateStr || today()).replace(/-/g, '');
    const key = prefix + d;
    let max = 0;
    list.forEach(x => {
      if (x.code && x.code.indexOf(key) === 0) {
        const n = Number(x.code.slice(key.length));
        if (n > max) max = n;
      }
    });
    return key + String(max + 1).padStart(3, '0');
  }

  // ===== 对外数据（每次返回副本，避免页面改动污染缓存） =====
  function data() {
    const c = ensure();
    return {
      receivables: c.recv.map(r => Object.assign({}, r)),
      payables: c.pay.map(p => Object.assign({}, p)),
      invoices: c.inv.map(enrichInvoice),
      payments: c.flow.map(p => Object.assign({}, p))
    };
  }

  // ===== 写操作 =====
  function addPayment(p) {
    const c = ensure();
    c.flow = [p].concat(c.flow);
    return write(LS.payment, c.flow);
  }

  function updatePayment(id, patch) {
    const c = ensure();
    c.flow = c.flow.map(p => (p.id === id ? Object.assign({}, p, patch) : p));
    return write(LS.payment, c.flow);
  }

  function addInvoice(v) {
    const c = ensure();
    c.inv = [v].concat(c.inv);
    return write(LS.invoice, c.inv);
  }

  function updateInvoice(id, patch) {
    const c = ensure();
    c.inv = c.inv.map(v => (v.id === id ? Object.assign({}, v, patch) : v));
    return write(LS.invoice, c.inv);
  }

  window.HZFinanceData = {
    TAX_RATES: TAX_RATES,
    today: today,
    data: data,
    receivedOf: receivedOf,
    paidOf: paidOf,
    recvStatus: recvStatus,
    payStatus: payStatus,
    isOverdue: isOverdue,
    invoiceTotalOf: invoiceTotalOf,
    nextCode: nextCode,
    addPayment: addPayment,
    updatePayment: updatePayment,
    addInvoice: addInvoice,
    updateInvoice: updateInvoice
  };

  return window.HZFinanceData;
})();
