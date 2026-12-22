// ===== 财务管理模块脚本 =====
// 单页四页签：应收结算 / 应付结算 / 发票管理 / 收付款与对账
// 数据来自 finance-data.js（localStorage 演示数据），页面负责检索、分页、
// 登记收付款、开票 / 作废、对账标记与 Excel 导出。
// 页面地址支持 ?tab=receivable|payable|invoice|payment 深链定位页签。
(function () {
  'use strict';

  const FIN = window.HZFinanceData;

  // 当前页态：页签 / 页码 / 每页条数 / 派生行
  const STATE = {
    tab: 'receivable',
    page: 1,
    pageSize: 10,
    rows: []
  };

  // 后端发票档案（/api/finance/invoices）：上传件与本地台账合并展示，source=upload
  let UPLOADS = [];

  // 订单列表缓存：上传发票时选择关联订单（/api/ledger）
  let ORDER_CACHE = null;

  // 页签元数据：标题、主按钮、检索占位、筛选项、表格最小宽度
  const TAB_META = {
    receivable: {
      label: '应收结算',
      desc: '按订单与客户归集应收款项，跟踪回款进度、逾期与开票情况',
      tableTitle: '应收结算台账',
      primaryLabel: '登记收款',
      placeholder: '搜索结算编号 / 客户 / 订单，空格分隔多个关键词',
      minw: 'min-w-recv',
      filters: [
        { field: 'status', label: '收款状态', options: ['未收款', '部分收款', '已结清'] },
        { field: 'overdue', label: '逾期情况', options: [{ v: '1', t: '已逾期' }, { v: '0', t: '未逾期' }] }
      ]
    },
    payable: {
      label: '应付结算',
      desc: '按分供方归集铁路、港口、汽运、仓储等应付费用，跟踪付款进度',
      tableTitle: '应付结算台账',
      primaryLabel: '登记付款',
      placeholder: '搜索结算编号 / 供应商 / 订单，空格分隔多个关键词',
      minw: 'min-w-pay',
      filters: [
        { field: 'status', label: '付款状态', options: ['未付款', '部分付款', '已付清'] },
        { field: 'kind', label: '费用类型', options: ['铁路运费', '港口作业费', '汽运费', '仓储费', '矿山货款'] }
      ]
    },
    invoice: {
      label: '发票管理',
      desc: '管理销项 / 进项发票的价税分离、开票状态与作废处理，并上传电子发票原件关联订单',
      tableTitle: '发票台账',
      primaryLabel: '新增发票',
      placeholder: '搜索发票号码 / 往来单位 / 关联订单或单据',
      minw: 'min-w-inv',
      filters: [
        { field: 'dir', label: '发票方向', options: ['销项', '进项'] },
        { field: 'status', label: '开票状态', options: ['待开票', '已开票', '已作废'] }
      ]
    },
    payment: {
      label: '收付款与对账',
      desc: '登记收款付款流水，完成银行流水与结算单的自动匹配与对账确认',
      tableTitle: '收付款流水',
      primaryLabel: '登记收付款',
      placeholder: '搜索流水号 / 往来单位 / 关联单据',
      minw: 'min-w-flow',
      filters: [
        { field: 'dir', label: '收支方向', options: ['收款', '付款'] },
        { field: 'status', label: '对账状态', options: ['未对账', '已对账'] }
      ]
    }
  };

  // 状态标签配色（复用 business.css 的结算状态变体）
  const TAG_CLS = {
    '未收款': 'unsettled', '部分收款': 'partial', '已结清': 'settled',
    '未付款': 'unsettled', '部分付款': 'partial', '已付清': 'settled',
    '待开票': 'partial', '已开票': 'settled', '已作废': 'terminated',
    '已上传': 'settled',
    '未对账': 'partial', '已对账': 'settled'
  };

  // ===== 工具 =====
  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function fmtAmount(n) {
    return Number(n || 0).toLocaleString('zh-CN', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2
    });
  }

  function money(n) { return '¥' + fmtAmount(n); }

  function fmtQty(n) {
    return Number(n || 0).toLocaleString('zh-CN', { maximumFractionDigits: 2 });
  }

  function round2(n) { return Math.round((Number(n) || 0) * 100) / 100; }

  function statusTag(s) {
    return '<span class="status-tag ' + (TAG_CLS[s] || '') + '">' + esc(s) + '</span>';
  }

  function genId(prefix) {
    return prefix + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  }

  function toast(msg, type) {
    if (window.HZApi && window.HZApi.toast) window.HZApi.toast(msg, type || 'success');
  }

  function optionsHtml(list, selected) {
    return list.map(o => {
      const v = typeof o === 'string' ? o : o.v;
      const t = typeof o === 'string' ? o : o.t;
      return '<option value="' + esc(v) + '"' + (String(v) === String(selected) ? ' selected' : '') + '>' + esc(t) + '</option>';
    }).join('');
  }

  // 单元格内容由列定义渲染；行 dataset 供检索过滤比较
  function attrs(map) {
    return Object.keys(map).map(k => ' data-' + k + '="' + esc(map[k]) + '"').join('');
  }

  function acts(list) {
    return '<div class="cell-actions">' + list.map(a =>
      '<button class="row-act ' + a.cls + '" type="button" data-act="' + a.act + '">' + a.text + '</button>'
    ).join('') + '</div>';
  }

  // ===== 数据派生：把结算单 / 发票 / 流水加工成表格行 =====
  function buildRows(tab, src) {
    const d = src || FIN.data();

    if (tab === 'receivable') {
      return d.receivables.map(r => {
        const received = FIN.receivedOf(r.code);
        const status = FIN.recvStatus(r.amount, received);
        return Object.assign({}, r, {
          received: received,
          remain: round2(r.amount - received),
          status: status,
          overdue: FIN.isOverdue(r.due_date, status === '已结清') ? '1' : '0',
          invoiced: FIN.invoiceTotalOf(r.code)
        });
      }).sort((a, b) => (a.bill_date < b.bill_date ? 1 : -1));
    }

    if (tab === 'payable') {
      return d.payables.map(p => {
        const paid = FIN.paidOf(p.code);
        const status = FIN.payStatus(p.amount, paid);
        return Object.assign({}, p, {
          paid: paid,
          remain: round2(p.amount - paid),
          status: status,
          overdue: FIN.isOverdue(p.due_date, status === '已付清') ? '1' : '0'
        });
      }).sort((a, b) => (a.due_date < b.due_date ? 1 : -1));
    }

    if (tab === 'invoice') {
      // 本地台账 + 后端上传档案合并（上传件带 source=upload，操作能力不同）
      return d.invoices.concat(UPLOADS).sort((a, b) => {
        const da = a.issue_date || '';
        const db = b.issue_date || '';
        if (da === db) return (a.code < b.code ? 1 : -1);
        return da < db ? 1 : -1;
      });
    }

    return d.payments.slice().sort((a, b) => {
      if (a.date === b.date) return (a.code < b.code ? 1 : -1);
      return a.date < b.date ? 1 : -1;
    });
  }

  function rowDataset(tab, r) {
    if (tab === 'receivable') {
      return { id: r.id, code: r.code, status: r.status, overdue: r.overdue, date: r.bill_date };
    }
    if (tab === 'payable') {
      return { id: r.id, code: r.code, status: r.status, kind: r.category, overdue: r.overdue, date: r.due_date };
    }
    if (tab === 'invoice') {
      return { id: r.id, code: r.code, dir: r.direction, status: r.status, date: r.issue_date || '', source: r.source || 'local' };
    }
    return { id: r.id, code: r.code, dir: r.direction, status: r.reconcile, date: r.date };
  }

  // ===== 列定义 =====
  const COLUMNS = {
    receivable: [
      { label: '序号', cls: 'col-index', render: (r, i) => i + 1 },
      { label: '结算编号', render: r => '<span class="fin-code">' + esc(r.code) + '</span>' },
      { label: '客户', render: r => esc(r.customer) },
      { label: '关联订单', render: r => esc(r.order_code) },
      { label: '货名', render: r => esc(r.cargo) },
      { label: '数量（吨）', cls: 'col-num', render: r => fmtQty(r.qty) },
      { label: '应收金额（元）', cls: 'col-num', render: r => fmtAmount(r.amount) },
      { label: '已收（元）', cls: 'col-num', render: r => fmtAmount(r.received) },
      { label: '未收（元）', cls: 'col-num', render: r => fmtAmount(r.remain) },
      { label: '账单日期', cls: 'col-date', render: r => esc(r.bill_date) },
      { label: '到期日', cls: 'col-date', render: r => esc(r.due_date) },
      { label: '收款状态', render: r => '<span class="fin-tags">' + statusTag(r.status) +
          (r.overdue === '1' ? '<span class="status-tag terminated">逾期</span>' : '') + '</span>' },
      { label: '已开票（元）', cls: 'col-num', render: r => fmtAmount(r.invoiced) },
      {
        label: '操作', cls: 'col-action', render: r => acts(
          [{ cls: 'detail', act: 'detail', text: '详情' }].concat(
            r.status === '已结清' ? [] : [{ cls: 'register', act: 'receive', text: '登记收款' }]
          )
        )
      }
    ],
    payable: [
      { label: '序号', cls: 'col-index', render: (r, i) => i + 1 },
      { label: '结算编号', render: r => '<span class="fin-code">' + esc(r.code) + '</span>' },
      { label: '费用类型', render: r => esc(r.category) },
      { label: '供应商', render: r => esc(r.supplier) },
      { label: '关联订单', render: r => esc(r.order_code) },
      { label: '数量（吨）', cls: 'col-num', render: r => fmtQty(r.qty) },
      { label: '应付金额（元）', cls: 'col-num', render: r => fmtAmount(r.amount) },
      { label: '已付（元）', cls: 'col-num', render: r => fmtAmount(r.paid) },
      { label: '未付（元）', cls: 'col-num', render: r => fmtAmount(r.remain) },
      { label: '到期日', cls: 'col-date', render: r => esc(r.due_date) },
      { label: '付款状态', render: r => '<span class="fin-tags">' + statusTag(r.status) +
          (r.overdue === '1' ? '<span class="status-tag terminated">逾期</span>' : '') + '</span>' },
      {
        label: '操作', cls: 'col-action', render: r => acts(
          [{ cls: 'detail', act: 'detail', text: '详情' }].concat(
            r.status === '已付清' ? [] : [{ cls: 'register', act: 'pay', text: '登记付款' }]
          )
        )
      }
    ],
    invoice: [
      { label: '序号', cls: 'col-index', render: (r, i) => i + 1 },
      { label: '发票号码', render: r => '<span class="fin-code">' + esc(r.code) + '</span>' },
      { label: '方向', render: r => esc(r.direction) },
      { label: '发票种类', render: r => esc(r.kind) },
      { label: '开票日期', cls: 'col-date', render: r => esc(r.issue_date || '—') },
      { label: '购方 / 销方', render: r => esc(r.counterparty) },
      { label: '关联订单', render: r => esc(r.order_code || '—') },
      { label: '关联单据', render: r => esc(r.related_code || '—') },
      { label: '金额（不含税）', cls: 'col-num', render: r => fmtAmount(r.amount) },
      { label: '税率', cls: 'col-num', render: r => Number(r.taxRate) + '%' },
      { label: '税额（元）', cls: 'col-num', render: r => fmtAmount(r.tax) },
      { label: '价税合计（元）', cls: 'col-num', render: r => fmtAmount(r.total) },
      { label: '状态', render: r => '<span class="fin-tags">' + statusTag(r.status) +
          (r.source === 'upload' ? '<span class="status-tag partial">含原件</span>' : '') + '</span>' },
      {
        label: '操作', cls: 'col-action', render: r => r.source === 'upload'
          ? acts([
              { cls: 'detail', act: 'detail', text: '详情' },
              { cls: 'issue', act: 'file-open', text: '预览' },
              { cls: 'register', act: 'file-download', text: '下载' },
              { cls: 'void', act: 'del-upload', text: '删除' }
            ])
          : acts(
              [{ cls: 'detail', act: 'detail', text: '详情' }]
                .concat(r.status === '待开票' ? [{ cls: 'issue', act: 'issue', text: '开具' }] : [])
                .concat(r.status !== '已作废' ? [{ cls: 'void', act: 'void', text: '作废' }] : [])
            )
      }
    ],
    payment: [
      { label: '序号', cls: 'col-index', render: (r, i) => i + 1 },
      { label: '流水号', render: r => '<span class="fin-code">' + esc(r.code) + '</span>' },
      { label: '方向', render: r => esc(r.direction) },
      { label: '交易日期', cls: 'col-date', render: r => esc(r.date) },
      { label: '金额（元）', cls: 'col-num', render: r => fmtAmount(r.amount) },
      { label: '结算方式', render: r => esc(r.method) },
      { label: '往来单位', render: r => esc(r.counterparty) },
      { label: '关联单据', render: r => esc(r.related_code) },
      { label: '对账状态', render: r => statusTag(r.reconcile) },
      { label: '经办人', render: r => esc(r.operator) },
      {
        label: '操作', cls: 'col-action', render: r => acts([
          { cls: 'detail', act: 'detail', text: '详情' },
          r.reconcile === '已对账'
            ? { cls: 'unrecon', act: 'recon', text: '取消对账' }
            : { cls: 'recon', act: 'recon', text: '对账' }
        ])
      }
    ]
  };

  // ===== 页签渲染 =====
  function setActiveNav() {
    const navbar = document.getElementById('navbar');
    if (!navbar) return;
    navbar.querySelectorAll('.nav-item.active, .nav-sub-item.active')
      .forEach(el => el.classList.remove('active'));

    const target = '财务管理 / ' + TAB_META[STATE.tab].label;
    navbar.querySelectorAll('.nav-item').forEach(item => {
      const label = item.querySelector('.label');
      const path = item.dataset.path || (label ? label.textContent.trim() : '');
      if (path !== '财务管理') return;
      item.classList.add('active');
      const group = item.closest('.nav-group');
      if (group) {
        group.classList.add('open');
        group.querySelectorAll('.nav-sub-item').forEach(sub => {
          if ((sub.dataset.path || '') === target) sub.classList.add('active');
        });
      }
    });
  }

  function renderTabs() {
    document.querySelectorAll('.fin-tab').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.tab === STATE.tab);
    });
  }

  function renderHeader() {
    const meta = TAB_META[STATE.tab];
    document.getElementById('pageDesc').textContent = meta.desc;
    document.getElementById('bannerTitle').textContent = meta.tableTitle;
    const btn = document.getElementById('primaryBtn');
    btn.textContent = meta.primaryLabel;
    btn.dataset.act = STATE.tab === 'invoice' ? 'new-invoice' : (STATE.tab === 'payment' ? 'new-payment' : 'register');
    // 上传发票仅发票页签可用（需关联订单并落盘原件）
    document.getElementById('uploadBtn').hidden = STATE.tab !== 'invoice';
  }

  // 检索工具条：按当前页签重建字段（关键词 + 下拉 + 日期区间）
  function renderToolbar() {
    const meta = TAB_META[STATE.tab];
    const form = document.getElementById('searchForm');
    const selects = meta.filters.map(f =>
      '<select class="field-input" data-filter="' + f.field + '" title="' + esc(f.label) + '">' +
        '<option value="">全部' + esc(f.label) + '</option>' + optionsHtml(f.options, '') +
      '</select>'
    ).join('');

    form.innerHTML =
      '<input class="field-input toolbar-input" type="text" data-filter="kw" placeholder="' + esc(meta.placeholder) + '" />' +
      selects +
      '<div class="field-date-range">' +
        '<input class="field-input" type="date" data-filter="dateStart" title="开始日期" />' +
        '<span class="date-sep">至</span>' +
        '<input class="field-input" type="date" data-filter="dateEnd" title="结束日期" />' +
      '</div>' +
      '<div class="toolbar-actions"><button class="btn btn-ghost" type="reset">重置</button></div>';
  }

  function renderTable() {
    const meta = TAB_META[STATE.tab];
    const cols = COLUMNS[STATE.tab];
    const table = document.getElementById('finTable');
    table.className = 'ledger-table fin-table ' + meta.minw;

    table.querySelector('thead tr').innerHTML = cols.map(c =>
      '<th' + (c.cls ? ' class="' + c.cls + '"' : '') + '>' + c.label + '</th>'
    ).join('');

    const tbody = table.querySelector('tbody');
    tbody.innerHTML = STATE.rows.map((r, i) =>
      '<tr' + attrs(rowDataset(STATE.tab, r)) + '>' +
        cols.map(c => '<td' + (c.cls ? ' class="' + c.cls + '"' : '') + '>' + c.render(r, i) + '</td>').join('') +
      '</tr>'
    ).join('') + (STATE.rows.length
      ? ''
      : '<tr class="empty-row"><td colspan="' + cols.length + '">当前页签暂无数据</td></tr>');
  }

  // KPI 汇总（按当前页签口径计算）
  function kpiCards() {
    const rows = STATE.rows;

    if (STATE.tab === 'receivable') {
      const total = rows.reduce((s, r) => s + r.amount, 0);
      const recv = rows.reduce((s, r) => s + r.received, 0);
      const remain = rows.reduce((s, r) => s + r.remain, 0);
      const overdue = rows.filter(r => r.overdue === '1').reduce((s, r) => s + r.remain, 0);
      const cleared = rows.filter(r => r.status === '已结清').length;
      return [
        { label: '应收总额', value: money(total), note: '共 <b>' + rows.length + '</b> 笔结算单', tone: 'blue' },
        { label: '已收款', value: money(recv), note: '回款率 <b>' + (total ? Math.round(recv / total * 100) : 0) + '%</b>', tone: 'green' },
        { label: '未收余额', value: money(remain), note: '已结清 <b>' + cleared + '</b> 笔', tone: 'orange' },
        { label: '逾期未收', value: money(overdue), note: '逾期单据 <b>' + rows.filter(r => r.overdue === '1').length + '</b> 笔', tone: 'red' }
      ];
    }

    if (STATE.tab === 'payable') {
      const total = rows.reduce((s, r) => s + r.amount, 0);
      const paid = rows.reduce((s, r) => s + r.paid, 0);
      const remain = rows.reduce((s, r) => s + r.remain, 0);
      const overdue = rows.filter(r => r.overdue === '1').reduce((s, r) => s + r.remain, 0);
      const cleared = rows.filter(r => r.status === '已付清').length;
      return [
        { label: '应付总额', value: money(total), note: '共 <b>' + rows.length + '</b> 笔费用单', tone: 'blue' },
        { label: '已付款', value: money(paid), note: '付款率 <b>' + (total ? Math.round(paid / total * 100) : 0) + '%</b>', tone: 'green' },
        { label: '未付余额', value: money(remain), note: '已付清 <b>' + cleared + '</b> 笔', tone: 'orange' },
        { label: '逾期未付', value: money(overdue), note: '逾期单据 <b>' + rows.filter(r => r.overdue === '1').length + '</b> 笔', tone: 'red' }
      ];
    }

    if (STATE.tab === 'invoice') {
      const valid = rows.filter(r => r.status !== '已作废');
      const total = valid.reduce((s, r) => s + r.total, 0);
      const tax = valid.reduce((s, r) => s + r.tax, 0);
      const pending = rows.filter(r => r.status === '待开票').reduce((s, r) => s + r.total, 0);
      const month = FIN.today().slice(0, 7);
      const monthAmt = valid.filter(r => (r.issue_date || '').indexOf(month) === 0)
        .reduce((s, r) => s + r.total, 0);
      return [
        { label: '有效发票价税合计', value: money(total), note: '有效 <b>' + valid.length + '</b> 张（已剔作废）', tone: 'blue' },
        { label: '税额合计', value: money(tax), note: '税额自动按税率分离', tone: 'green' },
        { label: '待开票金额', value: money(pending), note: '待开票 <b>' + rows.filter(r => r.status === '待开票').length + '</b> 张', tone: 'orange' },
        { label: '本月开票金额', value: money(monthAmt), note: '统计月份 <b>' + month + '</b>', tone: 'blue' }
      ];
    }

    const receipts = rows.filter(r => r.direction === '收款').reduce((s, r) => s + r.amount, 0);
    const payments = rows.filter(r => r.direction === '付款').reduce((s, r) => s + r.amount, 0);
    const recon = rows.filter(r => r.reconcile === '已对账').reduce((s, r) => s + r.amount, 0);
    const unrecon = rows.filter(r => r.reconcile !== '已对账');
    return [
      { label: '收款合计', value: money(receipts), note: '收款 <b>' + rows.filter(r => r.direction === '收款').length + '</b> 笔', tone: 'green' },
      { label: '付款合计', value: money(payments), note: '付款 <b>' + rows.filter(r => r.direction === '付款').length + '</b> 笔', tone: 'orange' },
      { label: '已对账金额', value: money(recon), note: '已确认对账 <b>' + rows.filter(r => r.reconcile === '已对账').length + '</b> 笔', tone: 'blue' },
      { label: '未对账金额', value: money(unrecon.reduce((s, r) => s + r.amount, 0)), note: '待对账 <b>' + unrecon.length + '</b> 笔', tone: 'red' }
    ];
  }

  function renderKpis() {
    document.getElementById('finKpis').innerHTML = kpiCards().map(c =>
      '<div class="fin-kpi tone-' + c.tone + '">' +
        '<div class="fk-label">' + c.label + '</div>' +
        '<div class="fk-value">' + c.value + '</div>' +
        '<div class="fk-note">' + c.note + '</div>' +
      '</div>'
    ).join('');
  }

  // 列表小标题右侧统计 + 页签数量徽标
  function renderCounts() {
    const rows = STATE.rows;
    let html = '';
    if (STATE.tab === 'receivable') {
      const total = rows.reduce((s, r) => s + r.amount, 0);
      html = '共 <em>' + rows.length + '</em> 笔 · 应收合计 <em>' + money(total) + '</em>';
    } else if (STATE.tab === 'payable') {
      const total = rows.reduce((s, r) => s + r.amount, 0);
      html = '共 <em>' + rows.length + '</em> 笔 · 应付合计 <em>' + money(total) + '</em>';
    } else if (STATE.tab === 'invoice') {
      const valid = rows.filter(r => r.status !== '已作废');
      const total = valid.reduce((s, r) => s + r.total, 0);
      html = '共 <em>' + rows.length + '</em> 张 · 价税合计 <em>' + money(total) + '</em>';
    } else {
      const total = rows.reduce((s, r) => s + r.amount, 0);
      html = '共 <em>' + rows.length + '</em> 笔 · 收付合计 <em>' + money(total) + '</em>';
    }
    document.getElementById('bannerStat').innerHTML = html;

    // 四个页签数量徽标
    const d = FIN.data();
    Object.keys(TAB_META).forEach(tab => {
      const el = document.querySelector('[data-count="' + tab + '"]');
      if (el) el.textContent = buildRows(tab, d).length;
    });
  }

  // ===== 检索 + 分页 =====
  function renderPage() {
    const tbody = document.querySelector('#finTable tbody');
    const rows = Array.from(tbody.querySelectorAll('tr:not(.empty-row)')).filter(r => !r.hidden);
    const total = rows.length;
    const pages = Math.max(1, Math.ceil(total / STATE.pageSize));
    if (STATE.page > pages) STATE.page = pages;
    if (STATE.page < 1) STATE.page = 1;

    const start = (STATE.page - 1) * STATE.pageSize;
    rows.forEach((r, i) => {
      r.style.display = (i < start || i >= start + STATE.pageSize) ? 'none' : '';
    });

    document.getElementById('pagerTotal').textContent = total;
    document.getElementById('pgPages').textContent = pages;
    document.getElementById('pgInput').value = STATE.page;
    document.getElementById('pgInput').max = pages;
    document.getElementById('pgFirst').disabled = STATE.page <= 1;
    document.getElementById('pgPrev').disabled = STATE.page <= 1;
    document.getElementById('pgNext').disabled = STATE.page >= pages;
    document.getElementById('pgLast').disabled = STATE.page >= pages;
  }

  function applyFilter(resetPage) {
    if (resetPage === true) STATE.page = 1;

    const form = document.getElementById('searchForm');
    const kwEl = form.querySelector('[data-filter="kw"]');
    const keywords = ((kwEl && kwEl.value) || '').trim().toLowerCase().split(/\s+/).filter(Boolean);
    const selects = Array.from(form.querySelectorAll('select[data-filter]'));
    const startEl = form.querySelector('[data-filter="dateStart"]');
    const endEl = form.querySelector('[data-filter="dateEnd"]');
    const start = startEl ? startEl.value : '';
    const end = endEl ? endEl.value : '';

    const tbody = document.querySelector('#finTable tbody');
    const rows = Array.from(tbody.querySelectorAll('tr:not(.empty-row)'));
    let visible = 0;

    rows.forEach(row => {
      const text = row.textContent.toLowerCase() + ' ' +
        Object.keys(row.dataset).map(k => row.dataset[k]).join(' ').toLowerCase();
      let ok = keywords.every(k => text.indexOf(k) > -1);

      selects.forEach(sel => {
        const v = sel.value;
        if (v && row.dataset[sel.dataset.filter] !== v) ok = false;
      });

      const date = row.dataset.date || '';
      if (start && (!date || date < start)) ok = false;
      if (end && (!date || date > end)) ok = false;

      row.hidden = !ok;
      if (ok) visible += 1;
    });

    // 序号按筛选后的可见顺序重排
    let idx = 0;
    rows.forEach(row => {
      if (row.hidden) return;
      const cell = row.querySelector('.col-index');
      if (cell) cell.textContent = ++idx;
    });

    const empty = tbody.querySelector('.empty-row');
    if (empty) empty.hidden = visible > 0;

    renderPage();
  }

  function bindPager() {
    const $ = id => document.getElementById(id);
    const pages = () => Math.max(1, Number($('pgPages').textContent) || 1);
    const go = p => { STATE.page = p; renderPage(); };

    $('pgFirst').addEventListener('click', () => go(1));
    $('pgPrev').addEventListener('click', () => go(STATE.page - 1));
    $('pgNext').addEventListener('click', () => go(STATE.page + 1));
    $('pgLast').addEventListener('click', () => go(pages()));

    $('pageSize').addEventListener('change', e => {
      STATE.pageSize = Number(e.target.value) || 10;
      STATE.page = 1;
      renderPage();
    });

    const jump = () => {
      let p = parseInt($('pgInput').value, 10);
      if (isNaN(p)) p = STATE.page;
      go(Math.min(Math.max(p, 1), pages()));
    };
    $('pgInput').addEventListener('change', jump);
    $('pgInput').addEventListener('keydown', e => { if (e.key === 'Enter') jump(); });
  }

  function bindToolbar() {
    const form = document.getElementById('searchForm');

    form.addEventListener('input', e => {
      if (e.target.matches('[data-filter]') && e.target.type === 'text') applyFilter(true);
    });
    form.addEventListener('change', e => {
      if (e.target.matches('[data-filter], select')) applyFilter(true);
    });
    form.addEventListener('submit', e => {
      e.preventDefault();
      applyFilter(true);
    });
    form.addEventListener('reset', () => {
      requestAnimationFrame(() => applyFilter(true));
    });
  }

  // ===== 页签切换 =====
  function switchTab(tab, pushUrl) {
    if (!TAB_META[tab]) tab = 'receivable';
    STATE.tab = tab;
    STATE.page = 1;
    STATE.rows = buildRows(tab);

    renderTabs();
    renderHeader();
    renderToolbar();
    renderTable();
    renderKpis();
    renderCounts();
    applyFilter(true);
    setActiveNav();

    if (pushUrl !== false && history.replaceState) {
      history.replaceState(null, '', location.pathname + '?tab=' + tab);
    }
  }

  // 写操作后刷新（保留检索条件与页码）
  function refresh() {
    STATE.rows = buildRows(STATE.tab);
    renderTable();
    renderKpis();
    renderCounts();
    applyFilter(false);
  }

  // ===== 抽屉 =====
  let drawerCtx = { tab: null, id: null, mode: null };

  function showDrawer(title, html) {
    document.getElementById('drawerTitle').textContent = title;
    const body = document.getElementById('drawerBody');
    body.innerHTML = html;
    body.scrollTop = 0;
    document.getElementById('drawerMask').hidden = false;
  }

  function closeDrawer() {
    document.getElementById('drawerMask').hidden = true;
    drawerCtx = { tab: null, id: null, mode: null };
  }

  function infoGrid(items) {
    return '<div class="info-grid">' + items.map(it =>
      '<div class="info-item span2">' +
        '<span class="info-label">' + it[0] + '</span>' +
        '<span class="info-value">' + it[1] + '</span>' +
      '</div>'
    ).join('') + '</div>';
  }

  function byId(tab, id) {
    return buildRows(tab).find(r => r.id === id) || null;
  }

  // ----- 详情抽屉 -----
  function openDetail(tab, id) {
    const r = byId(tab, id);
    if (!r) return;

    if (tab === 'receivable') {
      showDrawer('应收结算详情 · ' + r.code,
        '<div class="drawer-section"><div class="section-title">结算信息</div>' +
          infoGrid([
            ['结算编号', esc(r.code)],
            ['收款状态', '<span class="fin-tags">' + statusTag(r.status) +
              (r.overdue === '1' ? '<span class="status-tag terminated">逾期</span>' : '') + '</span>'],
            ['客户', esc(r.customer)],
            ['关联订单', esc(r.order_code)],
            ['合同编号', esc(r.contract_code || '—')],
            ['货名', esc(r.cargo)],
            ['数量（吨）', fmtQty(r.qty)],
            ['结算单价（元/吨）', fmtAmount(r.unit_price)],
            ['应收金额（元）', fmtAmount(r.amount)],
            ['已收金额（元）', fmtAmount(r.received)],
            ['未收余额（元）', fmtAmount(r.remain)],
            ['已开票金额（元）', fmtAmount(r.invoiced)],
            ['账单日期', esc(r.bill_date)],
            ['到期日', esc(r.due_date)],
            ['负责人', esc(r.owner || '—')],
            ['备注', esc(r.remark || '—')]
          ]) +
        '</div>' +
        '<div class="drawer-actions"><button class="btn btn-ghost" type="button" data-act="close">关闭</button></div>'
      );
      return;
    }

    if (tab === 'payable') {
      showDrawer('应付结算详情 · ' + r.code,
        '<div class="drawer-section"><div class="section-title">结算信息</div>' +
          infoGrid([
            ['结算编号', esc(r.code)],
            ['付款状态', '<span class="fin-tags">' + statusTag(r.status) +
              (r.overdue === '1' ? '<span class="status-tag terminated">逾期</span>' : '') + '</span>'],
            ['费用类型', esc(r.category)],
            ['供应商', esc(r.supplier)],
            ['关联订单', esc(r.order_code)],
            ['数量（吨）', fmtQty(r.qty)],
            ['结算单价（元/吨）', fmtAmount(r.unit_rate)],
            ['应付金额（元）', fmtAmount(r.amount)],
            ['已付金额（元）', fmtAmount(r.paid)],
            ['未付余额（元）', fmtAmount(r.remain)],
            ['账单日期', esc(r.bill_date)],
            ['到期日', esc(r.due_date)],
            ['负责人', esc(r.owner || '—')],
            ['备注', esc(r.remark || '—')]
          ]) +
        '</div>' +
        '<div class="drawer-actions"><button class="btn btn-ghost" type="button" data-act="close">关闭</button></div>'
      );
      return;
    }

    if (tab === 'invoice') {
      // 上传档案：展示订单关联与原件下载
      if (r.source === 'upload') {
        showDrawer('发票档案详情 · ' + r.code,
          '<div class="drawer-section"><div class="section-title">发票信息</div>' +
            infoGrid([
              ['发票号码', esc(r.code)],
              ['关联订单', esc(r.order_code || '—')],
              ['发票方向', esc(r.direction)],
              ['发票种类', esc(r.kind)],
              ['购方 / 销方', esc(r.counterparty || '—')],
              ['金额（不含税）', fmtAmount(r.amount)],
              ['税率', Number(r.taxRate) + '%'],
              ['税额（元）', fmtAmount(r.tax)],
              ['价税合计（元）', fmtAmount(r.total)],
              ['开票日期', esc(r.issue_date || '—')],
              ['发票文件', esc(r.file_name || '—')],
              ['文件大小', r.file_size ? (r.file_size / 1024 / 1024).toFixed(2) + ' MB' : '—'],
              ['上传人', esc(r.uploader || '—')],
              ['上传时间', esc((r.created_at || '').replace('T', ' ').slice(0, 19) || '—')],
              ['备注', esc(r.remark || '—')]
            ]) +
          '</div>' +
          '<div class="drawer-actions">' +
            '<button class="btn btn-ghost" type="button" data-act="close">关闭</button>' +
            '<button class="btn btn-ghost" type="button" data-act="file-download" data-url="' + esc(r.file_url || '') + '">下载原件</button>' +
            '<button class="btn btn-primary" type="button" data-act="file-open" data-url="' + esc(r.file_url || '') + '">预览原件</button>' +
          '</div>'
        );
        return;
      }

      showDrawer('发票详情 · ' + r.code,
        '<div class="drawer-section"><div class="section-title">发票信息</div>' +
          infoGrid([
            ['发票号码', esc(r.code)],
            ['状态', statusTag(r.status)],
            ['发票方向', esc(r.direction)],
            ['发票种类', esc(r.kind)],
            ['购方 / 销方', esc(r.counterparty)],
            ['关联单据', esc(r.related_code)],
            ['金额（不含税）', fmtAmount(r.amount)],
            ['税率', Number(r.taxRate) + '%'],
            ['税额（元）', fmtAmount(r.tax)],
            ['价税合计（元）', fmtAmount(r.total)],
            ['开票日期', esc(r.issue_date || '—')],
            ['备注', esc(r.remark || '—')]
          ]) +
        '</div>' +
        '<div class="drawer-actions"><button class="btn btn-ghost" type="button" data-act="close">关闭</button></div>'
      );
      return;
    }

    const reconTip = r.reconcile === '已对账'
      ? '<div class="fin-recon-tip">该笔流水已与银行回单核对一致，金额已计入对应结算单。</div>'
      : '<div class="fin-recon-tip pending">该笔流水尚未对账，请在核对银行回单后确认对账。</div>';

    showDrawer('流水详情 · ' + r.code,
      '<div class="drawer-section"><div class="section-title">收付款信息</div>' +
        infoGrid([
          ['流水号', esc(r.code)],
          ['收付方向', esc(r.direction)],
          ['对账状态', statusTag(r.reconcile)],
          ['交易日期', esc(r.date)],
          ['金额（元）', fmtAmount(r.amount)],
          ['结算方式', esc(r.method)],
          ['往来单位', esc(r.counterparty)],
          ['关联单据', esc(r.related_code)],
          ['收付账户', esc(r.bank || '—')],
          ['经办人', esc(r.operator || '—')],
          ['备注', esc(r.remark || '—')]
        ]) +
        reconTip +
      '</div>' +
      '<div class="drawer-actions">' +
        '<button class="btn btn-ghost" type="button" data-act="close">关闭</button>' +
        '<button class="btn btn-primary" type="button" data-act="toggle-recon" data-id="' + esc(r.id) + '">' +
          (r.reconcile === '已对账' ? '取消对账' : '确认对账') +
        '</button>' +
      '</div>'
    );
  }

  // ----- 登记收 / 付款抽屉（应收 / 应付共用；可从页头或行内发起） -----
  function openRegister(tab, id) {
    const isRecv = tab === 'receivable';
    const rows = buildRows(tab).filter(r => r.status !== (isRecv ? '已结清' : '已付清'));
    if (!rows.length) {
      toast('当前没有待' + (isRecv ? '收款' : '付款') + '的单据', 'info');
      return;
    }

    const selected = rows.find(r => r.id === id) || rows[0];
    const opts = rows.map(r => ({
      v: r.id,
      t: r.code + ' · ' + (isRecv ? r.customer : r.supplier) + ' · 未' + (isRecv ? '收 ' : '付 ') + fmtAmount(r.remain)
    }));

    const html =
      '<div class="form-tip info">' + (isRecv
        ? '登记收款后自动计入应收单据的已收金额，并联动收款状态。'
        : '登记付款后自动计入应付单据的已付金额，并联动付款状态。') + '</div>' +
      '<div class="form-tip" id="regError" hidden></div>' +
      '<div class="drawer-section">' +
        '<div class="section-title">' + (isRecv ? '收款' : '付款') + '单据</div>' +
        '<div class="form-grid">' +
          '<div class="form-item span2">' +
            '<label class="field-label" for="fRef">关联结算单 <i class="required">*</i></label>' +
            '<select class="field-input" id="fRef">' + optionsHtml(opts, selected.id) + '</select>' +
          '</div>' +
        '</div>' +
        '<div class="info-grid" id="regInfo"></div>' +
      '</div>' +
      '<div class="drawer-section">' +
        '<div class="section-title">本次登记</div>' +
        '<div class="form-grid">' +
          '<div class="form-item">' +
            '<label class="field-label" for="fAmount">' + (isRecv ? '收款' : '付款') + '金额（元） <i class="required">*</i></label>' +
            '<input class="field-input" type="number" min="0" step="0.01" id="fAmount" placeholder="0.00" />' +
          '</div>' +
          '<div class="form-item">' +
            '<label class="field-label" for="fDate">交易日期 <i class="required">*</i></label>' +
            '<input class="field-input" type="date" id="fDate" value="' + FIN.today() + '" />' +
          '</div>' +
          '<div class="form-item">' +
            '<label class="field-label" for="fMethod">结算方式</label>' +
            '<select class="field-input" id="fMethod">' + optionsHtml(['银行转账', '银行承兑汇票', '电汇', '现金'], '银行转账') + '</select>' +
          '</div>' +
          '<div class="form-item">' +
            '<label class="field-label" for="fBank">' + (isRecv ? '收款账户' : '付款账户') + '</label>' +
            '<input class="field-input" type="text" id="fBank" placeholder="开户行 / 账号（可空）" />' +
          '</div>' +
          '<div class="form-item span2">' +
            '<label class="field-label" for="fRemark">备注</label>' +
            '<textarea class="field-input" id="fRemark" rows="3" placeholder="资金备注（可空）"></textarea>' +
          '</div>' +
        '</div>' +
      '</div>' +
      '<div class="drawer-actions">' +
        '<button class="btn btn-ghost" type="button" data-act="cancel">取消</button>' +
        '<button class="btn btn-primary" type="button" data-act="save-register" data-dir="' + (isRecv ? '收款' : '付款') + '">确认登记</button>' +
      '</div>';

    drawerCtx = { tab: tab, id: selected.id, mode: 'register' };
    showDrawer((isRecv ? '登记收款' : '登记付款'), html);

    const fill = () => {
      const r = rows.find(x => x.id === document.getElementById('fRef').value) || rows[0];
      drawerCtx.id = r.id;
      document.getElementById('regInfo').innerHTML = [
        ['结算编号', esc(r.code)],
        ['往来单位', esc(isRecv ? r.customer : r.supplier)],
        ['关联订单', esc(r.order_code)],
        ['应收 / 应付金额（元）', fmtAmount(r.amount)],
        ['已' + (isRecv ? '收' : '付') + '（元）', fmtAmount(isRecv ? r.received : r.paid)],
        ['剩余未结（元）', '<b>' + fmtAmount(r.remain) + '</b>']
      ].map(it =>
        '<div class="info-item span2"><span class="info-label">' + it[0] + '</span>' +
        '<span class="info-value">' + it[1] + '</span></div>'
      ).join('');
      document.getElementById('fAmount').value = r.remain > 0 ? r.remain : '';
    };

    fill();
    document.getElementById('fRef').addEventListener('change', fill);
  }

  function saveRegister(dir) {
    const refId = document.getElementById('fRef').value;
    const rec = byId(drawerCtx.tab, refId);
    const amount = Number(document.getElementById('fAmount').value) || 0;
    const date = document.getElementById('fDate').value;
    const tip = document.getElementById('regError');

    const missing = [];
    if (!rec) missing.push('关联结算单');
    if (amount <= 0) missing.push('金额（需大于 0）');
    if (!date) missing.push('交易日期');
    if (missing.length) {
      tip.textContent = '请完善必填项：' + missing.join('、');
      tip.hidden = false;
      return;
    }
    tip.hidden = true;

    const isRecv = dir === '收款';
    if (amount > rec.remain &&
        !confirm('登记金额超过未结余额 ' + fmtAmount(rec.remain) + ' 元，是否继续？')) {
      return;
    }

    const d = FIN.data();
    const p = {
      id: genId('pm-'),
      code: FIN.nextCode(isRecv ? 'RC' : 'PY', d.payments, date),
      direction: dir,
      date: date,
      amount: amount,
      method: document.getElementById('fMethod').value,
      counterparty: isRecv ? rec.customer : rec.supplier,
      related_code: rec.code,
      bank: document.getElementById('fBank').value.trim(),
      reconcile: '未对账',
      operator: (window.HZAuth && window.HZAuth.user && (window.HZAuth.user.displayName || window.HZAuth.user.username)) || '财务部',
      remark: document.getElementById('fRemark').value.trim()
    };

    if (!FIN.addPayment(p)) {
      alert('保存失败：本地存储不可用，请检查浏览器设置');
      return;
    }

    closeDrawer();
    refresh();
    toast('已登记' + dir + ' ' + money(amount) + '，流水号 ' + p.code);
  }

  // ----- 新增发票抽屉（价税分离自动计算） -----
  function openInvoiceForm() {
    const d = FIN.data();
    const sales = d.receivables.map(r => ({ v: r.code, t: r.code + ' · ' + r.customer + ' · ' + fmtAmount(r.amount) }));
    const buys = d.payables.map(p => ({ v: p.code, t: p.code + ' · ' + p.supplier + ' · ' + fmtAmount(p.amount) }));

    const html =
      '<div class="form-tip info">选择关联单据后自动带出往来单位与价税合计，税额按所选税率自动分离。</div>' +
      '<div class="form-tip" id="invError" hidden></div>' +
      '<div class="form-grid">' +
        '<div class="form-item">' +
          '<label class="field-label" for="fDir">发票方向 <i class="required">*</i></label>' +
          '<select class="field-input" id="fDir">' + optionsHtml(['销项', '进项'], '销项') + '</select>' +
        '</div>' +
        '<div class="form-item">' +
          '<label class="field-label" for="fKind">发票种类</label>' +
          '<select class="field-input" id="fKind">' + optionsHtml(['增值税专用发票', '增值税普通发票'], '增值税专用发票') + '</select>' +
        '</div>' +
        '<div class="form-item span2">' +
          '<label class="field-label" for="fRel">关联单据 <i class="required">*</i></label>' +
          '<select class="field-input" id="fRel">' + optionsHtml(sales, '') + '</select>' +
        '</div>' +
        '<div class="form-item span2">' +
          '<label class="field-label" for="fParty">购方 / 销方</label>' +
          '<input class="field-input" type="text" id="fParty" readonly placeholder="选择关联单据后自动带出" />' +
        '</div>' +
        '<div class="form-item">' +
          '<label class="field-label" for="fRate">税率</label>' +
          '<select class="field-input" id="fRate">' + optionsHtml(FIN.TAX_RATES.map(r => ({ v: r, t: r + '%' })), 9) + '</select>' +
        '</div>' +
        '<div class="form-item">' +
          '<label class="field-label" for="fTotal">价税合计（元） <i class="required">*</i></label>' +
          '<input class="field-input" type="number" min="0" step="0.01" id="fTotal" placeholder="0.00" />' +
        '</div>' +
        '<div class="form-item">' +
          '<label class="field-label" for="fAmount">金额（不含税，元）</label>' +
          '<input class="field-input" type="text" id="fAmount" readonly />' +
        '</div>' +
        '<div class="form-item">' +
          '<label class="field-label" for="fTax">税额（元）</label>' +
          '<input class="field-input" type="text" id="fTax" readonly />' +
        '</div>' +
        '<div class="form-item">' +
          '<label class="field-label" for="fDate">开票日期</label>' +
          '<input class="field-input" type="date" id="fDate" value="' + FIN.today() + '" />' +
        '</div>' +
        '<div class="form-item">' +
          '<label class="field-label" for="fStatus">开票状态</label>' +
          '<select class="field-input" id="fStatus">' + optionsHtml(['已开票', '待开票'], '已开票') + '</select>' +
        '</div>' +
        '<div class="form-item span2">' +
          '<label class="field-label" for="fRemark">备注</label>' +
          '<textarea class="field-input" id="fRemark" rows="3" placeholder="发票备注（可空）"></textarea>' +
        '</div>' +
      '</div>' +
      '<div class="drawer-actions">' +
        '<button class="btn btn-ghost" type="button" data-act="cancel">取消</button>' +
        '<button class="btn btn-primary" type="button" data-act="save-invoice">保存发票</button>' +
      '</div>';

    drawerCtx = { tab: 'invoice', id: null, mode: 'invoice' };
    showDrawer('新增发票', html);

    const $ = id => document.getElementById(id);

    // 税率 / 价税合计 → 自动分离不含税金额与税额
    const calc = () => {
      const total = Number($('fTotal').value) || 0;
      const rate = Number($('fRate').value) || 0;
      const amount = round2(total / (1 + rate / 100));
      $('fAmount').value = fmtAmount(amount);
      $('fTax').value = fmtAmount(round2(total - amount));
    };

    // 切换方向：重建关联单据选项
    const fillRel = () => {
      const isSales = $('fDir').value === '销项';
      $('fRel').innerHTML = optionsHtml(isSales ? sales : buys, '');
      onRel();
    };

    const onRel = () => {
      const code = $('fRel').value;
      const rec = (code.charAt(0) === 'F' && code.charAt(1) === 'R')
        ? d.receivables.find(x => x.code === code)
        : d.payables.find(x => x.code === code);
      if (!rec) {
        $('fParty').value = '';
        return;
      }
      $('fParty').value = rec.customer || rec.supplier || '';
      $('fTotal').value = rec.amount;
      calc();
    };

    $('fDir').addEventListener('change', fillRel);
    $('fRel').addEventListener('change', onRel);
    $('fRate').addEventListener('change', calc);
    $('fTotal').addEventListener('input', calc);
    onRel();
  }

  function saveInvoice() {
    const $ = id => document.getElementById(id);
    const direction = $('fDir').value;
    const related = $('fRel').value;
    const total = Number($('fTotal').value) || 0;
    const rate = Number($('fRate').value) || 0;
    const status = $('fStatus').value;
    const issueDate = $('fDate').value;
    const tip = $('invError');

    const missing = [];
    if (!related) missing.push('关联单据');
    if (total <= 0) missing.push('价税合计（需大于 0）');
    if (status === '已开票' && !issueDate) missing.push('开票日期');
    if (missing.length) {
      tip.textContent = '请完善必填项：' + missing.join('、');
      tip.hidden = false;
      return;
    }
    tip.hidden = true;

    const amount = round2(total / (1 + rate / 100));
    const d = FIN.data();
    const v = {
      id: genId('fi-'),
      code: FIN.nextCode('IN', d.invoices, issueDate || FIN.today()),
      direction: direction,
      kind: $('fKind').value,
      counterparty: $('fParty').value,
      related_code: related,
      amount: amount,
      taxRate: rate,
      issue_date: status === '已开票' ? issueDate : '',
      status: status,
      remark: $('fRemark').value.trim()
    };

    if (!FIN.addInvoice(v)) {
      alert('保存失败：本地存储不可用，请检查浏览器设置');
      return;
    }

    closeDrawer();
    refresh();
    toast('已新增' + direction + '发票 ' + v.code + '，价税合计 ' + money(total));
  }

  // ----- 登记收付款（收付款页签页头入口，先选方向再选单据） -----
  function openPaymentForm() {
    const d = FIN.data();
    const lists = {
      '收款': d.receivables.map(r => ({ v: r.code, t: r.code + ' · ' + r.customer + ' · 应收 ' + fmtAmount(r.amount) })),
      '付款': d.payables.map(p => ({ v: p.code, t: p.code + ' · ' + p.supplier + ' · 应付 ' + fmtAmount(p.amount) }))
    };

    const html =
      '<div class="form-tip info">登记后自动生成收付款流水，并计入对应结算单的已收 / 已付金额。</div>' +
      '<div class="form-tip" id="payError" hidden></div>' +
      '<div class="form-grid">' +
        '<div class="form-item">' +
          '<label class="field-label" for="pDir">收付方向 <i class="required">*</i></label>' +
          '<select class="field-input" id="pDir">' + optionsHtml(['收款', '付款'], '收款') + '</select>' +
        '</div>' +
        '<div class="form-item">' +
          '<label class="field-label" for="pDate">交易日期 <i class="required">*</i></label>' +
          '<input class="field-input" type="date" id="pDate" value="' + FIN.today() + '" />' +
        '</div>' +
        '<div class="form-item span2">' +
          '<label class="field-label" for="pRel">关联单据 <i class="required">*</i></label>' +
          '<select class="field-input" id="pRel">' + optionsHtml(lists['收款'], '') + '</select>' +
        '</div>' +
        '<div class="form-item">' +
          '<label class="field-label" for="pAmount">金额（元） <i class="required">*</i></label>' +
          '<input class="field-input" type="number" min="0" step="0.01" id="pAmount" placeholder="0.00" />' +
        '</div>' +
        '<div class="form-item">' +
          '<label class="field-label" for="pMethod">结算方式</label>' +
          '<select class="field-input" id="pMethod">' + optionsHtml(['银行转账', '银行承兑汇票', '电汇', '现金'], '银行转账') + '</select>' +
        '</div>' +
        '<div class="form-item span2">' +
          '<label class="field-label" for="pParty">往来单位</label>' +
          '<input class="field-input" type="text" id="pParty" readonly />' +
        '</div>' +
        '<div class="form-item span2">' +
          '<label class="field-label" for="pBank">收付账户</label>' +
          '<input class="field-input" type="text" id="pBank" placeholder="开户行 / 账号（可空）" />' +
        '</div>' +
        '<div class="form-item span2">' +
          '<label class="field-label" for="pRemark">备注</label>' +
          '<textarea class="field-input" id="pRemark" rows="3" placeholder="资金备注（可空）"></textarea>' +
        '</div>' +
      '</div>' +
      '<div class="drawer-actions">' +
        '<button class="btn btn-ghost" type="button" data-act="cancel">取消</button>' +
        '<button class="btn btn-primary" type="button" data-act="save-payment">确认登记</button>' +
      '</div>';

    drawerCtx = { tab: 'payment', id: null, mode: 'payment' };
    showDrawer('登记收付款', html);

    const $ = id => document.getElementById(id);

    const onRel = () => {
      const code = $('pRel').value;
      const rec = d.receivables.find(x => x.code === code) || d.payables.find(x => x.code === code);
      if (!rec) { $('pParty').value = ''; return; }
      $('pParty').value = rec.customer || rec.supplier || '';
      const received = FIN.receivedOf(code);
      const paid = FIN.paidOf(code);
      const remain = round2(rec.amount - (code.indexOf('FR') === 0 ? received : paid));
      $('pAmount').value = remain > 0 ? remain : '';
    };

    const fillRel = () => {
      $('pRel').innerHTML = optionsHtml(lists[$('pDir').value], '');
      onRel();
    };

    $('pDir').addEventListener('change', fillRel);
    $('pRel').addEventListener('change', onRel);
    onRel();
  }

  function savePaymentForm() {
    const $ = id => document.getElementById(id);
    const direction = $('pDir').value;
    const code = $('pRel').value;
    const amount = Number($('pAmount').value) || 0;
    const date = $('pDate').value;
    const tip = $('payError');

    const missing = [];
    if (!code) missing.push('关联单据');
    if (amount <= 0) missing.push('金额（需大于 0）');
    if (!date) missing.push('交易日期');
    if (missing.length) {
      tip.textContent = '请完善必填项：' + missing.join('、');
      tip.hidden = false;
      return;
    }
    tip.hidden = true;

    const d = FIN.data();
    const p = {
      id: genId('pm-'),
      code: FIN.nextCode(direction === '收款' ? 'RC' : 'PY', d.payments, date),
      direction: direction,
      date: date,
      amount: amount,
      method: $('pMethod').value,
      counterparty: $('pParty').value,
      related_code: code,
      bank: $('pBank').value.trim(),
      reconcile: '未对账',
      operator: (window.HZAuth && window.HZAuth.user && (window.HZAuth.user.displayName || window.HZAuth.user.username)) || '财务部',
      remark: $('pRemark').value.trim()
    };

    if (!FIN.addPayment(p)) {
      alert('保存失败：本地存储不可用，请检查浏览器设置');
      return;
    }

    closeDrawer();
    refresh();
    toast('已登记' + direction + ' ' + money(amount) + '，流水号 ' + p.code);
  }

  // ----- 发票上传：后端档案（finance.invoice_file）与订单关联 -----
  // 后端返回 snake_case（与 DB 一致），这里归一化为台账行口径（税 / 价税合计派生）
  function normalizeUpload(u) {
    const amount = round2(u.amount);
    const taxRate = Number(u.tax_rate) || 0;
    return {
      id: 'up-' + u.id,
      upload_id: u.id,
      source: 'upload',
      code: u.invoice_no,
      direction: u.direction,
      kind: u.kind || '增值税专用发票',
      counterparty: u.counterparty || '',
      order_code: u.order_code || '',
      related_code: '',
      amount: amount,
      taxRate: taxRate,
      tax: round2(u.tax_amount != null ? u.tax_amount : amount * taxRate / 100),
      total: round2(u.total_amount != null ? u.total_amount : amount * (1 + taxRate / 100)),
      issue_date: u.issue_date || '',
      status: '已上传',
      file_name: u.file_name || '',
      file_url: u.file_url || '',
      file_size: Number(u.file_size) || 0,
      uploader: u.uploader || '',
      created_at: u.created_at || '',
      remark: u.remark || ''
    };
  }

  function loadUploads() {
    return fetch('/api/finance/invoices', { credentials: 'same-origin' })
      .then(resp => resp.json().catch(() => null))
      .then(body => {
        if (!body || !body.ok || !Array.isArray(body.data)) return;
        UPLOADS = body.data.map(normalizeUpload);
      })
      .catch(() => { /* 后端不可用时仅展示本地台账 */ });
  }

  // 订单列表：上传发票必须关联订单台账中的订单
  function loadOrders() {
    if (ORDER_CACHE) return Promise.resolve(ORDER_CACHE);
    return fetch('/api/ledger', { credentials: 'same-origin' })
      .then(resp => resp.json().catch(() => null))
      .then(body => {
        if (!body || !body.ok || !Array.isArray(body.data)) return [];
        ORDER_CACHE = body.data
          .filter(o => o && o.order_code)
          .map(o => ({
            code: o.order_code,
            customer: o.customer || '',
            cargo: o.cargo_name || ''
          }));
        return ORDER_CACHE;
      })
      .catch(() => []);
  }

  function orderOptions(orders) {
    return orders.map(o => ({
      v: o.code,
      t: o.code + ' · ' + (o.customer || '未知客户') + (o.cargo ? ' · ' + o.cargo : '')
    }));
  }

  function openFile(url, download) {
    if (!url) return;
    window.open(url + (download ? '?download=1' : ''), '_blank');
  }

  function openUploadForm() {
    const html =
      '<div class="form-tip info">发票原件将保存到服务器并与所选订单建立关联；支持 PDF / JPG / PNG，单个文件不超过 10MB。</div>' +
      '<div class="form-tip" id="uploadError" hidden></div>' +
      '<div class="form-grid">' +
        '<div class="form-item span2">' +
          '<label class="field-label" for="uOrder">关联订单 <i class="required">*</i></label>' +
          '<select class="field-input" id="uOrder"><option value="">订单加载中…</option></select>' +
        '</div>' +
        '<div class="form-item">' +
          '<label class="field-label" for="uNo">发票号码 <i class="required">*</i></label>' +
          '<input class="field-input" type="text" id="uNo" maxlength="40" placeholder="如：25612000000012345678" />' +
        '</div>' +
        '<div class="form-item">' +
          '<label class="field-label" for="uDate">开票日期</label>' +
          '<input class="field-input" type="date" id="uDate" value="' + FIN.today() + '" />' +
        '</div>' +
        '<div class="form-item">' +
          '<label class="field-label" for="uDir">发票方向</label>' +
          '<select class="field-input" id="uDir">' + optionsHtml(['销项', '进项'], '销项') + '</select>' +
        '</div>' +
        '<div class="form-item">' +
          '<label class="field-label" for="uKind">发票种类</label>' +
          '<select class="field-input" id="uKind">' + optionsHtml(['增值税专用发票', '增值税普通发票'], '增值税专用发票') + '</select>' +
        '</div>' +
        '<div class="form-item span2">' +
          '<label class="field-label" for="uParty">购方 / 销方</label>' +
          '<input class="field-input" type="text" id="uParty" placeholder="选择订单后自动带出，可修改" />' +
        '</div>' +
        '<div class="form-item">' +
          '<label class="field-label" for="uAmount">金额（不含税，元） <i class="required">*</i></label>' +
          '<input class="field-input" type="number" min="0" step="0.01" id="uAmount" placeholder="0.00" />' +
        '</div>' +
        '<div class="form-item">' +
          '<label class="field-label" for="uRate">税率</label>' +
          '<select class="field-input" id="uRate">' + optionsHtml(FIN.TAX_RATES.map(r => ({ v: r, t: r + '%' })), 9) + '</select>' +
        '</div>' +
        '<div class="form-item span2">' +
          '<label class="field-label" for="uTotal">价税合计（元）</label>' +
          '<input class="field-input" type="text" id="uTotal" readonly value="0.00" />' +
        '</div>' +
        '<div class="form-item span2">' +
          '<label class="field-label" for="uFile">发票原件 <i class="required">*</i></label>' +
          '<input class="field-input" type="file" id="uFile" accept=".pdf,.jpg,.jpeg,.png,application/pdf,image/jpeg,image/png" />' +
        '</div>' +
        '<div class="form-item span2">' +
          '<label class="field-label" for="uRemark">备注</label>' +
          '<input class="field-input" type="text" id="uRemark" maxlength="200" placeholder="可空" />' +
        '</div>' +
      '</div>' +
      '<div class="drawer-actions">' +
        '<button class="btn btn-ghost" type="button" data-act="cancel">取消</button>' +
        '<button class="btn btn-primary" type="button" data-act="do-upload">上传并关联</button>' +
      '</div>';

    showDrawer('上传发票 · 关联订单', html);

    const $ = id => document.getElementById(id);
    const calc = () => {
      const amount = round2($('uAmount').value);
      const rate = Number($('uRate').value) || 0;
      $('uTotal').value = fmtAmount(round2(amount * (1 + rate / 100)));
    };
    $('uAmount').addEventListener('input', calc);
    $('uRate').addEventListener('change', calc);

    loadOrders().then(orders => {
      const sel = document.getElementById('uOrder');
      if (!sel) return;   // 抽屉已关闭
      if (!orders.length) {
        sel.innerHTML = '<option value="">订单加载失败，请确认服务已启动</option>';
        return;
      }
      sel.innerHTML = '<option value="">请选择关联订单</option>' + optionsHtml(orderOptions(orders), '');
      sel.addEventListener('change', () => {
        const hit = orders.find(o => o.code === sel.value);
        if (hit) $('uParty').value = hit.customer;
      });
    });
  }

  function submitUpload() {
    const $ = id => document.getElementById(id);
    const tip = $('uploadError');
    const orderCode = $('uOrder').value;
    const invoiceNo = $('uNo').value.trim();
    const amount = round2($('uAmount').value);
    const file = $('uFile').files && $('uFile').files[0];

    const missing = [];
    if (!orderCode) missing.push('关联订单');
    if (!invoiceNo) missing.push('发票号码');
    if (!(amount > 0)) missing.push('不含税金额（需大于 0）');
    if (!file) missing.push('发票原件');
    if (missing.length) {
      tip.textContent = '请完善必填项：' + missing.join('、');
      tip.hidden = false;
      return;
    }

    const fd = new FormData();
    fd.append('invoice_no', invoiceNo);
    fd.append('order_code', orderCode);
    fd.append('direction', $('uDir').value);
    fd.append('kind', $('uKind').value);
    fd.append('counterparty', $('uParty').value.trim());
    fd.append('amount', String(amount));
    fd.append('tax_rate', $('uRate').value);
    fd.append('issue_date', $('uDate').value || '');
    fd.append('remark', $('uRemark').value.trim());
    fd.append('file', file);

    const btn = document.querySelector('[data-act="do-upload"]');
    if (btn) {
      btn.disabled = true;
      btn.textContent = '上传中…';
    }
    tip.hidden = true;

    fetch('/api/finance/invoices', { method: 'POST', body: fd, credentials: 'same-origin' })
      .then(resp => resp.json().catch(() => null))
      .then(body => {
        if (!body || !body.ok) {
          throw new Error((body && body.error && body.error.message) || '上传失败，请稍后重试');
        }
        closeDrawer();
        return loadUploads().then(() => {
          refresh();
          toast('发票 ' + body.data.invoice_no + ' 已上传并关联订单 ' + body.data.order_code);
        });
      })
      .catch(err => {
        tip.textContent = err.message || '上传失败';
        tip.hidden = false;
        if (btn) {
          btn.disabled = false;
          btn.textContent = '上传并关联';
        }
      });
  }

  function removeUpload(id) {
    const row = byId('invoice', id);
    if (!row || !row.upload_id) return;
    if (!confirm('确定删除发票档案「' + row.code + '」及其原件吗？删除后不可恢复。')) return;
    fetch('/api/finance/invoices/' + encodeURIComponent(row.upload_id), {
      method: 'DELETE',
      credentials: 'same-origin'
    })
      .then(resp => resp.json().catch(() => null))
      .then(body => {
        if (!body || !body.ok) {
          throw new Error((body && body.error && body.error.message) || '删除失败');
        }
        closeDrawer();
        return loadUploads().then(() => {
          refresh();
          toast('发票档案 ' + row.code + ' 已删除', 'info');
        });
      })
      .catch(err => alert(err.message || '删除失败'));
  }

  // ----- 发票开具 / 作废、流水对账 -----
  function issueInvoice(id) {
    const v = byId('invoice', id);
    if (!v || v.source === 'upload' || v.status !== '待开票') return;
    if (!confirm('确认按当前信息开具发票「' + v.code + '」？')) return;
    if (!FIN.updateInvoice(id, { status: '已开票', issue_date: FIN.today() })) {
      alert('操作失败：本地存储不可用');
      return;
    }
    refresh();
    toast('发票 ' + v.code + ' 已开具');
  }

  function voidInvoice(id) {
    const v = byId('invoice', id);
    if (!v || v.source === 'upload' || v.status === '已作废') return;
    if (!confirm('确定作废发票「' + v.code + '」吗？作废后不计入开票金额。')) return;
    if (!FIN.updateInvoice(id, { status: '已作废' })) {
      alert('操作失败：本地存储不可用');
      return;
    }
    refresh();
    toast('发票 ' + v.code + ' 已作废', 'info');
  }

  function toggleRecon(id) {
    const p = byId('payment', id);
    if (!p) return;
    const next = p.reconcile === '已对账' ? '未对账' : '已对账';
    if (!FIN.updatePayment(id, { reconcile: next })) {
      alert('操作失败：本地存储不可用');
      return;
    }
    closeDrawer();
    refresh();
    toast('流水 ' + p.code + ' 已' + (next === '已对账' ? '确认对账' : '取消对账'), next === '已对账' ? 'success' : 'info');
  }

  // ===== 导出 Excel =====
  function exportExcel() {
    if (!STATE.rows.length) {
      alert('当前页签暂无数据可导出');
      return;
    }
    if (!window.XLSX) {
      alert('导出组件加载失败，请刷新页面后重试');
      return;
    }

    const tab = STATE.tab;
    let headers = [];
    let rows = [];

    if (tab === 'receivable') {
      headers = ['序号', '结算编号', '客户', '关联订单', '合同编号', '货名', '数量（吨）', '单价（元/吨）',
        '应收金额（元）', '已收（元）', '未收（元）', '账单日期', '到期日', '收款状态', '是否逾期', '已开票（元）', '负责人'];
      rows = STATE.rows.map((r, i) => [i + 1, r.code, r.customer, r.order_code, r.contract_code, r.cargo,
        r.qty, r.unit_price, r.amount, r.received, r.remain, r.bill_date, r.due_date, r.status,
        r.overdue === '1' ? '是' : '否', r.invoiced, r.owner]);
    } else if (tab === 'payable') {
      headers = ['序号', '结算编号', '费用类型', '供应商', '关联订单', '数量（吨）', '单价（元/吨）',
        '应付金额（元）', '已付（元）', '未付（元）', '账单日期', '到期日', '付款状态', '是否逾期', '负责人'];
      rows = STATE.rows.map((r, i) => [i + 1, r.code, r.category, r.supplier, r.order_code, r.qty, r.unit_rate,
        r.amount, r.paid, r.remain, r.bill_date, r.due_date, r.status, r.overdue === '1' ? '是' : '否', r.owner]);
    } else if (tab === 'invoice') {
      headers = ['序号', '发票号码', '方向', '发票种类', '开票日期', '购方 / 销方', '关联订单', '关联单据',
        '金额（不含税）', '税率', '税额（元）', '价税合计（元）', '状态', '发票文件', '备注'];
      rows = STATE.rows.map((r, i) => [i + 1, r.code, r.direction, r.kind, r.issue_date, r.counterparty,
        r.order_code || '', r.related_code || '', r.amount, r.taxRate + '%', r.tax, r.total, r.status,
        r.file_name || '', r.remark]);
    } else {
      headers = ['序号', '流水号', '方向', '交易日期', '金额（元）', '结算方式', '往来单位',
        '关联单据', '对账状态', '收付账户', '经办人', '备注'];
      rows = STATE.rows.map((r, i) => [i + 1, r.code, r.direction, r.date, r.amount, r.method,
        r.counterparty, r.related_code, r.reconcile, r.bank, r.operator, r.remark]);
    }

    const ws = XLSX.utils.aoa_to_sheet([headers].concat(rows));
    ws['!cols'] = headers.map(h => ({ wch: Math.max(10, String(h).length * 2) }));

    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, TAB_META[tab].label);

    const d = new Date();
    const stamp = d.getFullYear() + String(d.getMonth() + 1).padStart(2, '0') + String(d.getDate()).padStart(2, '0');
    XLSX.writeFile(wb, '财务管理_' + TAB_META[tab].label + '_' + stamp + '.xlsx');
    toast('已导出 ' + rows.length + ' 条' + TAB_META[tab].label + '记录');
  }

  // ===== 事件绑定 =====
  function initTabsAndActions() {
    document.getElementById('finTabs').addEventListener('click', e => {
      const btn = e.target.closest('.fin-tab');
      if (!btn) return;
      switchTab(btn.dataset.tab);
    });

    document.getElementById('primaryBtn').addEventListener('click', () => {
      if (STATE.tab === 'invoice') openInvoiceForm();
      else if (STATE.tab === 'payment') openPaymentForm();
      else openRegister(STATE.tab);
    });

    // 发票页签专有：上传电子发票并关联订单
    document.getElementById('uploadBtn').addEventListener('click', openUploadForm);

    document.getElementById('exportBtn').addEventListener('click', exportExcel);
  }

  function initTableActions() {
    const tbody = document.querySelector('#finTable tbody');
    tbody.addEventListener('click', e => {
      const btn = e.target.closest('[data-act]');
      if (!btn) return;
      const tr = btn.closest('tr[data-id]');
      if (!tr) return;
      const id = tr.dataset.id;
      const act = btn.dataset.act;

      if (act === 'detail') openDetail(STATE.tab, id);
      else if (act === 'receive') openRegister('receivable', id);
      else if (act === 'pay') openRegister('payable', id);
      else if (act === 'issue') issueInvoice(id);
      else if (act === 'void') voidInvoice(id);
      else if (act === 'recon') toggleRecon(id);
      else if (act === 'del-upload') removeUpload(id);
      else if (act === 'file-open' || act === 'file-download') {
        const row = byId('invoice', id);
        if (row) openFile(row.file_url, act === 'file-download');
      }
    });
  }

  function initDrawer() {
    const mask = document.getElementById('drawerMask');
    document.getElementById('drawerClose').addEventListener('click', closeDrawer);
    mask.addEventListener('click', e => {
      if (e.target === mask) closeDrawer();
    });
    document.addEventListener('keydown', e => {
      if (e.key === 'Escape' && !mask.hidden) closeDrawer();
    });

    mask.addEventListener('click', e => {
      const btn = e.target.closest('[data-act]');
      if (!btn) return;
      const act = btn.dataset.act;

      if (act === 'close' || act === 'cancel') closeDrawer();
      else if (act === 'save-register') saveRegister(btn.dataset.dir);
      else if (act === 'save-invoice') saveInvoice();
      else if (act === 'save-payment') savePaymentForm();
      else if (act === 'toggle-recon') toggleRecon(btn.dataset.id);
      else if (act === 'do-upload') submitUpload();
      else if (act === 'file-open' || act === 'file-download') {
        openFile(btn.dataset.url, act === 'file-download');
      }
    });
  }

  // ===== 启动 =====
  function boot() {
    const params = new URLSearchParams(location.search);
    const tab = params.get('tab');
    STATE.tab = TAB_META[tab] ? tab : 'receivable';

    initTabsAndActions();
    initTableActions();
    initDrawer();
    bindPager();
    bindToolbar();

    switchTab(STATE.tab, false);

    // 拉取后端发票档案（不可用时静默降级为本地台账），到位后补刷计数与列表
    loadUploads().then(() => {
      renderCounts();
      if (STATE.tab === 'invoice') refresh();
    });

    // 导航栏异步加载：已就绪立即高亮，否则等待加载完成事件
    const navbar = document.getElementById('navbar');
    if (navbar && navbar.children.length) setActiveNav();
    else document.addEventListener('navbar:loaded', setActiveNav, { once: true });
  }

  boot();
})();
