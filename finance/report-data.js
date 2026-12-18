// ===== 财务 · 资金与成本核算数据层 =====
// 报表口径对齐纸质《业务资金核算 / 成本核算》：
//   业务资金核算（收付实现制）：资金收入 - 资金支出 = 资金结余
//   成本核算（权责发生制）：主营业务收入 - 主营业务成本 - 管理费用 - 财务费用 = 利润总额
// 明细按期间（yyyy-MM）落 localStorage，首次访问写入 2026-11 种子（金额与纸质报表一致）。
// 合计、结余、利润总额均由明细派生，避免手写合计与明细打架。
window.HZReportData = (function () {
  'use strict';

  const KEY = 'hz_finance_report_v1';

  // 科目定义：group 区分两张报表，order 决定展示顺序
  const CATS = {
    fund_income:     { label: '资金收入',     group: 'fund' },
    fund_expense:    { label: '资金支出',     group: 'fund' },
    main_revenue:    { label: '主营业务收入', group: 'cost' },
    main_cost:       { label: '主营业务成本', group: 'cost' },
    admin_expense:   { label: '管理费用',     group: 'cost' },
    finance_expense: { label: '财务费用',     group: 'cost' }
  };

  const CAT_ORDER = ['fund_income', 'fund_expense', 'main_revenue', 'main_cost', 'admin_expense', 'finance_expense'];

  // 种子：2026 年 11 月（对应纸质报表金额）
  const SEED = {
    '2026-11': [
      { id: 'rp-f1', category: 'fund_income', name: '邯郸市交投物流有限公司', amount: 1175874.37, remark: '铁路运费及代理费回款' },
      { id: 'rp-f2', category: 'fund_expense', name: '沧州沧港铁路有限公司', amount: 617641.60, remark: '邯黄铁路运费' },
      { id: 'rp-f3', category: 'fund_expense', name: '河北建投交通多式联运有限责任公司', amount: 558232.77, remark: '多式联运运费' },
      { id: 'rp-c1', category: 'main_revenue', name: '邯郸市交投物流有限公司', amount: 1046028.18, remark: '运输服务收入（不含税）' },
      { id: 'rp-c2', category: 'main_cost', name: '沧州沧港铁路有限公司', amount: 523714.77, remark: '铁路运费成本' },
      { id: 'rp-c3', category: 'main_cost', name: '河北建投交通多式联运有限责任公司', amount: 514031.30, remark: '联运运费成本' },
      { id: 'rp-c4', category: 'main_cost', name: '取送车费', amount: 5272.66, remark: '曹庄镇站取送车' },
      { id: 'rp-a1', category: 'admin_expense', name: '人员支出', amount: 84162.37, remark: '工资、社保及公积金' },
      { id: 'rp-a2', category: 'admin_expense', name: '办公支出', amount: 39323.80, remark: '办公、差旅及租赁' },
      { id: 'rp-x1', category: 'finance_expense', name: '银行手续费', amount: 577.06, remark: '' }
    ]
  };

  function round2(n) { return Math.round((Number(n) || 0) * 100) / 100; }

  function read() {
    try {
      const raw = localStorage.getItem(KEY);
      if (raw) {
        const v = JSON.parse(raw);
        if (v && typeof v === 'object' && !Array.isArray(v)) return v;
      }
    } catch (e) { /* 存储不可用或数据损坏：回退种子 */ }
    return null;
  }

  function write(map) {
    try {
      localStorage.setItem(KEY, JSON.stringify(map));
      return true;
    } catch (e) {
      return false;
    }
  }

  let cache = null;

  function ensure() {
    if (cache) return cache;
    let map = read();
    if (!map) {
      map = {};
      Object.keys(SEED).forEach(period => {
        map[period] = SEED[period].map(x => Object.assign({}, x));
      });
      write(map);
    }
    cache = map;
    return cache;
  }

  function currentMonth() {
    const d = new Date();
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0');
  }

  // 有数据的期间（倒序）
  function periods() {
    return Object.keys(ensure())
      .filter(p => Array.isArray(ensure()[p]) && ensure()[p].length)
      .sort()
      .reverse();
  }

  function defaultPeriod() {
    const list = periods();
    return list.length ? list[0] : currentMonth();
  }

  // 期间内明细（按科目顺序 + 录入顺序返回副本）
  function list(period) {
    const arr = ensure()[period] || [];
    return arr.slice()
      .sort((a, b) => {
        const d = CAT_ORDER.indexOf(a.category) - CAT_ORDER.indexOf(b.category);
        return d !== 0 ? d : (a.id < b.id ? -1 : 1);
      })
      .map(x => Object.assign({}, x));
  }

  function hasPeriod(period) {
    return periods().indexOf(period) !== -1;
  }

  function addItem(period, item) {
    const map = ensure();
    if (!Array.isArray(map[period])) map[period] = [];
    map[period].push({
      id: 'rp-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5),
      category: item.category,
      name: item.name,
      amount: round2(item.amount),
      remark: item.remark || ''
    });
    return write(map);
  }

  function removeItem(period, id) {
    const map = ensure();
    if (!Array.isArray(map[period])) return false;
    map[period] = map[period].filter(x => x.id !== id);
    return write(map);
  }

  // 汇总：所有合计由明细派生
  function summary(period) {
    const items = list(period);
    const sumOf = cat => round2(items
      .filter(x => x.category === cat)
      .reduce((s, x) => s + (Number(x.amount) || 0), 0));

    const fundIncome = sumOf('fund_income');
    const fundExpense = sumOf('fund_expense');
    const mainRevenue = sumOf('main_revenue');
    const mainCost = sumOf('main_cost');
    const adminExpense = sumOf('admin_expense');
    const financeExpense = sumOf('finance_expense');

    return {
      items: items,
      counts: {
        fund_income: items.filter(x => x.category === 'fund_income').length,
        fund_expense: items.filter(x => x.category === 'fund_expense').length,
        main_revenue: items.filter(x => x.category === 'main_revenue').length,
        main_cost: items.filter(x => x.category === 'main_cost').length,
        admin_expense: items.filter(x => x.category === 'admin_expense').length,
        finance_expense: items.filter(x => x.category === 'finance_expense').length
      },
      fundIncome: fundIncome,
      fundExpense: fundExpense,
      fundBalance: round2(fundIncome - fundExpense),
      mainRevenue: mainRevenue,
      mainCost: mainCost,
      adminExpense: adminExpense,
      financeExpense: financeExpense,
      costTotal: round2(mainCost + adminExpense + financeExpense),
      profit: round2(mainRevenue - mainCost - adminExpense - financeExpense)
    };
  }

  window.HZReportData = {
    CATS: CATS,
    CAT_ORDER: CAT_ORDER,
    periods: periods,
    defaultPeriod: defaultPeriod,
    hasPeriod: hasPeriod,
    list: list,
    addItem: addItem,
    removeItem: removeItem,
    summary: summary
  };

  return window.HZReportData;
})();
