// ===== 资金与成本核算报表页脚本 =====
// 页面结构对齐纸质《业务资金核算 / 成本核算》：
//   左：业务资金核算（资金收入 / 资金支出 / 资金结余）
//   右：成本核算（主营业务收入 / 主营业务成本 / 管理费用 / 财务费用 / 利润总额）
// 明细可按期间新增与删除，合计与利润总额全部由明细派生。
(function () {
  'use strict';

  const RD = window.HZReportData;

  const STATE = { period: RD.defaultPeriod() };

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

  function round2(n) { return Math.round((Number(n) || 0) * 100) / 100; }

  function optionsHtml(list, selected) {
    return list.map(o => {
      const v = typeof o === 'string' ? o : o.v;
      const t = typeof o === 'string' ? o : o.t;
      return '<option value="' + esc(v) + '"' + (String(v) === String(selected) ? ' selected' : '') + '>' + esc(t) + '</option>';
    }).join('');
  }

  function toast(msg, type) {
    if (window.HZApi && window.HZApi.toast) window.HZApi.toast(msg, type || 'success');
  }

  // '2026-11' → '2026年11月'
  function periodLabel(p) {
    const parts = String(p || '').split('-');
    if (parts.length !== 2) return p || '';
    return parts[0] + '年' + Number(parts[1]) + '月';
  }

  // ===== 渲染：KPI =====
  function renderKpis(s) {
    const cards = [
      {
        label: '资金收入', value: money(s.fundIncome), tone: 'blue',
        note: '资金流入 <b>' + s.counts.fund_income + '</b> 笔'
      },
      {
        label: '资金支出', value: money(s.fundExpense), tone: 'orange',
        note: '资金流出 <b>' + s.counts.fund_expense + '</b> 笔'
      },
      {
        label: '资金结余', value: money(s.fundBalance),
        tone: s.fundBalance >= -0.005 ? 'green' : 'red',
        note: s.fundBalance >= -0.005 ? '当期收支平衡' : '当期支出大于收入'
      },
      {
        label: '利润总额', value: money(s.profit),
        tone: s.profit >= -0.005 ? 'green' : 'red',
        note: '成本费用合计 <b>' + money(s.costTotal) + '</b>'
      }
    ];

    document.getElementById('reportKpis').innerHTML = cards.map(c =>
      '<div class="fin-kpi tone-' + c.tone + '">' +
        '<div class="fk-label">' + c.label + '</div>' +
        '<div class="fk-value">' + c.value + '</div>' +
        '<div class="fk-note">' + c.note + '</div>' +
      '</div>'
    ).join('');
  }

  // ===== 渲染：报表行 =====
  function itemRow(it) {
    return '<tr class="rpt-item" data-id="' + esc(it.id) + '">' +
      '<td class="rpt-name-cell">' +
        '<span class="rpt-name">' + esc(it.name) + '</span>' +
        (it.remark ? '<span class="rpt-remark">' + esc(it.remark) + '</span>' : '') +
      '</td>' +
      '<td class="amt">' + fmtAmount(it.amount) + '</td>' +
      '<td class="rpt-act">' +
        '<button class="rpt-del" type="button" data-act="del" data-id="' + esc(it.id) + '">删除</button>' +
      '</td>' +
    '</tr>';
  }

  // 一个科目标题 + 明细 + 合计
  function sectionHtml(cat, items, total, title) {
    const rows = items.length
      ? items.map(itemRow).join('')
      : '<tr class="rpt-empty-row"><td colspan="3">暂无明细，点击右上角「新增明细」录入</td></tr>';

    return '<tr class="rpt-sec"><td colspan="3">' + esc(title || RD.CATS[cat].label) + '</td></tr>' +
      rows +
      '<tr class="rpt-total">' +
        '<td>合计</td>' +
        '<td class="amt">' + fmtAmount(total) + '</td>' +
        '<td class="rpt-act"></td>' +
      '</tr>';
  }

  function resultRow(label, amount) {
    const cls = amount < -0.005 ? ' neg' : (amount > 0.005 ? ' pos' : '');
    return '<tr class="rpt-result' + cls + '">' +
      '<td>' + esc(label) + '</td>' +
      '<td class="amt">' + fmtAmount(amount) + '</td>' +
      '<td class="rpt-act"></td>' +
    '</tr>';
  }

  function renderReports(s) {
    const itemsOf = cat => s.items.filter(x => x.category === cat);

    document.getElementById('fundTitle').textContent = '业务资金核算 · ' + periodLabel(STATE.period);
    document.getElementById('costTitle').textContent = '成本核算 · ' + periodLabel(STATE.period);

    document.getElementById('fundBody').innerHTML =
      '<table class="rpt-table">' +
        '<colgroup><col /><col class="rpt-col-amt" /><col class="rpt-col-act" /></colgroup>' +
        '<tbody>' +
          sectionHtml('fund_income', itemsOf('fund_income'), s.fundIncome) +
          sectionHtml('fund_expense', itemsOf('fund_expense'), s.fundExpense) +
          resultRow('资金结余', s.fundBalance) +
        '</tbody>' +
      '</table>';

    document.getElementById('costBody').innerHTML =
      '<table class="rpt-table">' +
        '<colgroup><col /><col class="rpt-col-amt" /><col class="rpt-col-act" /></colgroup>' +
        '<tbody>' +
          sectionHtml('main_revenue', itemsOf('main_revenue'), s.mainRevenue, '一、主营业务收入') +
          sectionHtml('main_cost', itemsOf('main_cost'), s.mainCost, '二、主营业务成本') +
          sectionHtml('admin_expense', itemsOf('admin_expense'), s.adminExpense, '三、管理费用') +
          sectionHtml('finance_expense', itemsOf('finance_expense'), s.financeExpense, '四、财务费用') +
          resultRow('利润总额', s.profit) +
        '</tbody>' +
      '</table>';
  }

  function render() {
    const s = RD.summary(STATE.period);
    renderKpis(s);
    renderReports(s);
  }

  // ===== 新增明细抽屉 =====
  function catOptions(selected) {
    const groups = [
      { label: '业务资金核算', keys: ['fund_income', 'fund_expense'] },
      { label: '成本核算', keys: ['main_revenue', 'main_cost', 'admin_expense', 'finance_expense'] }
    ];
    return groups.map(g =>
      '<optgroup label="' + esc(g.label) + '">' +
        g.keys.map(k => '<option value="' + k + '"' + (k === selected ? ' selected' : '') + '>' +
          esc(RD.CATS[k].label) + '</option>').join('') +
      '</optgroup>'
    ).join('');
  }

  function openAddDrawer() {
    const html =
      '<div class="form-tip info">明细计入当前核算期间 <b>' + esc(periodLabel(STATE.period)) + '</b>，保存后自动重算合计与利润总额。</div>' +
      '<div class="form-tip" id="rptError" hidden></div>' +
      '<div class="form-grid">' +
        '<div class="form-item span2">' +
          '<label class="field-label" for="fCat">核算科目 <i class="required">*</i></label>' +
          '<select class="field-input" id="fCat">' + catOptions('fund_income') + '</select>' +
        '</div>' +
        '<div class="form-item span2">' +
          '<label class="field-label" for="fName">项目名称 <i class="required">*</i></label>' +
          '<input class="field-input" type="text" id="fName" maxlength="60" placeholder="如：邯郸市交投物流有限公司 / 人员支出 / 取送车费" />' +
        '</div>' +
        '<div class="form-item">' +
          '<label class="field-label" for="fAmount">金额（元） <i class="required">*</i></label>' +
          '<input class="field-input" type="number" min="0" step="0.01" id="fAmount" placeholder="0.00" />' +
        '</div>' +
        '<div class="form-item">' +
          '<label class="field-label" for="fRemark">备注</label>' +
          '<input class="field-input" type="text" id="fRemark" maxlength="60" placeholder="可空" />' +
        '</div>' +
      '</div>' +
      '<div class="drawer-actions">' +
        '<button class="btn btn-ghost" type="button" data-act="cancel">取消</button>' +
        '<button class="btn btn-primary" type="button" data-act="save-item">保存明细</button>' +
      '</div>';

    showDrawer('新增核算明细', html);
  }

  function saveItem() {
    const $ = id => document.getElementById(id);
    const cat = $('fCat').value;
    const name = $('fName').value.trim();
    const amount = round2($('fAmount').value);
    const tip = $('rptError');

    const missing = [];
    if (!RD.CATS[cat]) missing.push('核算科目');
    if (!name) missing.push('项目名称');
    if (!(amount > 0)) missing.push('金额（需大于 0）');
    if (missing.length) {
      tip.textContent = '请完善必填项：' + missing.join('、');
      tip.hidden = false;
      return;
    }
    tip.hidden = true;

    if (!RD.addItem(STATE.period, { category: cat, name: name, amount: amount, remark: $('fRemark').value.trim() })) {
      alert('保存失败：本地存储不可用，请检查浏览器设置');
      return;
    }

    closeDrawer();
    render();
    toast('已新增' + RD.CATS[cat].label + '明细「' + name + '」' + money(amount));
  }

  // ===== 删除明细 =====
  function removeItem(id) {
    const item = RD.list(STATE.period).find(x => x.id === id);
    if (!item) return;
    if (!confirm('确认删除「' + item.name + '」这条' + RD.CATS[item.category].label + '明细吗？')) return;
    if (!RD.removeItem(STATE.period, id)) {
      alert('删除失败：本地存储不可用');
      return;
    }
    render();
    toast('已删除明细「' + item.name + '」', 'info');
  }

  // ===== 抽屉 =====
  function showDrawer(title, html) {
    document.getElementById('drawerTitle').textContent = title;
    const body = document.getElementById('drawerBody');
    body.innerHTML = html;
    body.scrollTop = 0;
    document.getElementById('drawerMask').hidden = false;
  }

  function closeDrawer() {
    document.getElementById('drawerMask').hidden = true;
  }

  // ===== 导出 Excel（资金核算 / 成本核算两张工作表） =====
  function exportExcel() {
    if (!window.XLSX) {
      alert('导出组件加载失败，请刷新页面后重试');
      return;
    }

    const s = RD.summary(STATE.period);
    const itemsOf = cat => s.items.filter(x => x.category === cat);
    const label = periodLabel(STATE.period);

    // 资金核算
    const fundRows = [['业务资金核算（' + label + '）', '', ''], ['项目', '金额（元）', '备注']];
    const pushSection = (cat, total, title) => {
      fundRows.push([title || RD.CATS[cat].label, '', '']);
      itemsOf(cat).forEach(x => fundRows.push([x.name, x.amount, x.remark || '']));
      fundRows.push(['合计', total, '']);
    };
    pushSection('fund_income', s.fundIncome);
    pushSection('fund_expense', s.fundExpense);
    fundRows.push(['资金结余', s.fundBalance, '']);

    // 成本核算
    const costRows = [['成本核算（' + label + '）', '', ''], ['项目', '金额（元）', '备注']];
    const pushCostSection = (cat, total, title) => {
      costRows.push([title, '', '']);
      itemsOf(cat).forEach(x => costRows.push([x.name, x.amount, x.remark || '']));
      costRows.push(['合计', total, '']);
    };
    pushCostSection('main_revenue', s.mainRevenue, '一、主营业务收入');
    pushCostSection('main_cost', s.mainCost, '二、主营业务成本');
    pushCostSection('admin_expense', s.adminExpense, '三、管理费用');
    pushCostSection('finance_expense', s.financeExpense, '四、财务费用');
    costRows.push(['利润总额', s.profit, '']);

    const wb = XLSX.utils.book_new();
    const wsFund = XLSX.utils.aoa_to_sheet(fundRows);
    wsFund['!cols'] = [{ wch: 34 }, { wch: 16 }, { wch: 24 }];
    XLSX.utils.book_append_sheet(wb, wsFund, '业务资金核算');

    const wsCost = XLSX.utils.aoa_to_sheet(costRows);
    wsCost['!cols'] = [{ wch: 34 }, { wch: 16 }, { wch: 24 }];
    XLSX.utils.book_append_sheet(wb, wsCost, '成本核算');

    XLSX.writeFile(wb, '资金与成本核算_' + STATE.period + '.xlsx');
    toast('已导出 ' + label + '资金与成本核算报表');
  }

  // ===== 导航高亮 =====
  function setActiveNav() {
    const navbar = document.getElementById('navbar');
    if (!navbar) return;

    navbar.querySelectorAll('.nav-item.active, .nav-sub-item.active')
      .forEach(el => el.classList.remove('active'));

    navbar.querySelectorAll('.nav-item').forEach(item => {
      const label = item.querySelector('.label');
      const path = item.dataset.path || (label ? label.textContent.trim() : '');
      if (path !== '财务管理') return;
      item.classList.add('active');
      const group = item.closest('.nav-group');
      if (!group) return;
      group.classList.add('open');
      group.querySelectorAll('.nav-sub-item').forEach(sub => {
        if ((sub.dataset.path || '') === '财务管理 / 资金与成本核算') sub.classList.add('active');
      });
    });
  }

  // ===== 事件绑定 =====
  function bind() {
    document.getElementById('period').addEventListener('change', e => {
      STATE.period = e.target.value || RD.defaultPeriod();
      e.target.value = STATE.period;
      render();
    });

    document.getElementById('addBtn').addEventListener('click', openAddDrawer);
    document.getElementById('exportBtn').addEventListener('click', exportExcel);

    document.getElementById('drawerMask').addEventListener('click', e => {
      const btn = e.target.closest('[data-act]');
      if (!btn) {
        if (e.target === document.getElementById('drawerMask')) closeDrawer();
        return;
      }
      if (btn.dataset.act === 'cancel') closeDrawer();
      else if (btn.dataset.act === 'save-item') saveItem();
    });

    document.getElementById('drawerClose').addEventListener('click', closeDrawer);
    document.addEventListener('keydown', e => {
      if (e.key === 'Escape' && !document.getElementById('drawerMask').hidden) closeDrawer();
    });

    ['fundBody', 'costBody'].forEach(id => {
      document.getElementById(id).addEventListener('click', e => {
        const btn = e.target.closest('[data-act="del"]');
        if (!btn) return;
        removeItem(btn.dataset.id);
      });
    });
  }

  // ===== 启动 =====
  function boot() {
    const periodInput = document.getElementById('period');
    periodInput.value = STATE.period;

    bind();
    render();

    const navbar = document.getElementById('navbar');
    if (navbar && navbar.children.length) setActiveNav();
    else document.addEventListener('navbar:loaded', setActiveNav, { once: true });
  }

  boot();
})();
