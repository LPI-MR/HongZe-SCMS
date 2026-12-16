// ===== order-plan 模块脚本（订单管理 · 运输方案页）=====
// 复刻 hongze_demo PlanReportPage：订单 / 港口 / 铁路 / 公路 / 运输方案五节报告
// + 批次可编辑表（编辑 / 保存双态切换）+ 分配摘要与汇总指标 + PDF 打印导出
// 依赖 flow-data.js 提供的共享数据层
(function () {
  'use strict';

  // 本页对应的导航路径（与 navbar.html 中 data-path 一致）
  const NAV_PATH = '订单管理';

  // 设置导航栏选中态：子项高亮 + 展开父级菜单（父按钮不具备独立停留态）
  function setActiveNav() {
    const navbar = document.getElementById('navbar');
    if (!navbar) return;

    navbar.querySelectorAll('.active').forEach(el => el.classList.remove('active'));

    const item = navbar.querySelector(`[data-path="${NAV_PATH}"]`);
    if (item) {
      item.classList.add('active');
      const group = item.closest('.nav-group');
      if (group) group.classList.add('open');
    }
  }

  // 导航栏为异步加载：已加载则直接设置，否则等待 navbar:loaded 事件
  const navbar = document.getElementById('navbar');
  if (navbar && navbar.children.length) {
    setActiveNav();
  } else {
    document.addEventListener('navbar:loaded', setActiveNav, { once: true });
  }

  /* ==================== 页面状态 ==================== */

  const data = window.HZFlowData;
  const $ = id => document.getElementById(id);
  const els = {
    missing: $('missing'),
    steps: $('steps'),
    stepBackForm: $('step-back-form'),
    stepBackPort: $('step-back-port'),
    stepBackCapacity: $('step-back-capacity'),
    head: $('head'),
    headMono: $('head-mono'),
    headStatus: $('head-status'),
    savedTip: $('saved-tip'),
    toast: $('toast'),
    orderSection: $('order-section'),
    orderKv: $('order-kv'),
    portSection: $('port-section'),
    portKv: $('port-kv'),
    railSection: $('rail-section'),
    railRows: $('rail-rows'),
    roadSection: $('road-section'),
    roadRows: $('road-rows'),
    costHint: $('cost-hint'),
    planSection: $('plan-section'),
    planSummary: $('plan-summary'),
    batchRows: $('batch-rows'),
    btnAddBatch: $('btn-add-batch'),
    mFreight: $('m-freight'),
    mFreightNote: $('m-freight-note'),
    mLead: $('m-lead'),
    mLeadNote: $('m-lead-note'),
    footer: $('footer'),
    btnPrev: $('btn-prev'),
    btnDetail: $('btn-detail'),
    rptSub: $('rpt-sub'),
    rptOrderKv: $('rpt-order-kv'),
    rptPortBlock: $('rpt-port-block'),
    rptPortKv: $('rpt-port-kv'),
    rptRailRows: $('rpt-rail-rows'),
    rptRoadRows: $('rpt-road-rows'),
    rptBatchRows: $('rpt-batch-rows'),
    rptMetrics: $('rpt-metrics'),
  };

  const id = new URLSearchParams(location.search).get('id') || '';
  let order = null;     // 当前流程订单（loadData 装载）
  let savedPlan = null; // 已保存方案（loadData 装载）
  let batches = [];     // 批次编辑模型（loadData 装载；批次深拷贝，避免直接改动存储）
  let caps = [];        // 该订单运力通道（批次通道下拉与联动来源）
  let editing = false;  // 编辑态开关（无方案时初始即编辑态）

  // 装载数据：订单 + 已存方案 + 运力（须在 HZDB.ready 之后调用）
  function loadData() {
    order = id ? data.getOrder(id) : undefined;

    savedPlan = data.getPlan(id);
    batches = savedPlan && Array.isArray(savedPlan.batches)
      ? savedPlan.batches.map(b => ({ ...b }))
      : [];
    caps = data.listCapacities(id);
    editing = !savedPlan;
  }

  /* ==================== 通用 / 保存提示 ==================== */

  let toastTimer = null;
  function toast(msg, type) {
    els.toast.textContent = msg;
    els.toast.classList.toggle('error', type === 'error');
    els.toast.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => els.toast.classList.remove('show'), 2200);
  }

  let savedTimer = null;
  function showSaved() {
    els.savedTip.hidden = false;
    clearTimeout(savedTimer);
    savedTimer = setTimeout(() => { els.savedTip.hidden = true; }, 1800);
  }

  /* ==================== 通道选项 ==================== */

  // 通道类型显示名称（未知类型回退原值）
  function channelTypeLabel(t) {
    const meta = data.CHANNEL_META[t];
    return meta ? meta.label : t;
  }

  // 批次通道下拉选项：逐运力行生成（批次按 capacityId 关联运力行，不再按类型去重）；
  // label 取运力显示名（含中转站），同显示名多行时追加承运商 / 行序区分
  function channelOptions() {
    const dup = {};
    caps.forEach(c => {
      const base = data.channelLabel(c) + '|' + (c.carrier || '');
      dup[base] = (dup[base] || 0) + 1;
    });
    const used = {};
    return caps.map(c => {
      let label = data.channelLabel(c);
      if (dup[label + '|' + (c.carrier || '')] > 1 && c.carrier) label += '（' + c.carrier + '）';
      if (used[label]) { used[label] += 1; label += ' #' + used[label]; }
      else used[label] = 1;
      return { capacityId: c.id, type: c.channelType, label };
    });
  }

  /* ==================== 批次操作 ==================== */

  // 添加批次：默认取第一条运力行（通道 / 时效 / 单价随行联动）；无运力时阻断
  function addBatch() {
    if (!caps.length) {
      toast('尚无可用运力，请先在运力方案环节录入并保存运力后再添加批次', 'error');
      return;
    }
    const first = caps[0];
    batches.push({
      batchNo: batches.length + 1,
      qty: 0,
      capacityId: first.id,
      channelType: first.channelType,
      leadTime: Number(first.leadTime) || 0,
      price: Number(first.price) || 0,
      remark: '',
    });
    renderBatches();
    refreshSummary();
  }

  // 删除批次：移除后批次号重新编号
  function removeBatch(idx) {
    if (idx < 0 || idx >= batches.length) return;
    batches.splice(idx, 1);
    batches.forEach((b, i) => { b.batchNo = i + 1; });
    renderBatches();
    refreshSummary();
  }

  // 更新批次运量：时效 / 单价随运力行只读联动（仅运量可编辑）；直更运费小计与摘要（不重渲染，避免输入中断）
  function setBatch(idx, f, v) {
    const b = batches[idx];
    if (!b || f !== 'qty') return;
    b.qty = Number(v) || 0;
    const tr = document.querySelector('[data-bidx="' + idx + '"]');
    const sub = tr && tr.querySelector('[data-bsub]');
    if (sub) sub.textContent = data.fmtMoney(b.qty * b.price);
    refreshSummary();
  }

  // 批次通道显示名（报告态）：按 capacityId 解析运力行显示名（与编辑态下拉同源）；
  // 失效引用（运力行已删 / 变更）标注「待核对」；无 capacityId 的旧数据回退类型名
  function batchChannelLabel(b) {
    const cap = caps.find(c => c.id === b.capacityId);
    if (cap) return data.channelLabel(cap);
    return channelTypeLabel(b.channelType) + (b.capacityId ? '（待核对）' : '');
  }

  // 切换批次通道（按 capacityId）：时效 / 单价随所选运力行联动；回退占位项不改动批次
  function onBatchChannelChange(idx, capId) {
    const b = batches[idx];
    if (!b) return;
    const cap = caps.find(c => c.id === capId);
    if (!cap) return;
    b.capacityId = cap.id;
    b.channelType = cap.channelType;
    b.leadTime = Number(cap.leadTime) || 0;
    b.price = Number(cap.price) || 0;
    renderBatches();   // 时效 / 单价为只读联动展示，整表重渲染同步
    refreshSummary();
  }

  /* ==================== 汇总指标 ==================== */

  // 汇总计算：已分配量 / 待分配量 / 运输总价 / 加权时效 / 最长时效
  function computeSummary() {
    let allocatedTotal = 0;
    let totalFreight = 0;
    let weighted = 0;
    let maxLead = 0;
    batches.forEach(b => {
      if (b.qty > 0) {
        allocatedTotal += b.qty;
        if (b.price > 0) totalFreight += b.qty * b.price;
        if (b.leadTime > 0) weighted += b.qty * b.leadTime;
      }
      if (b.leadTime > maxLead) maxLead = b.leadTime;
    });
    const cargoTotal = Number(order.cargoTotal) || 0;
    const remaining = cargoTotal - allocatedTotal;
    const weightedLeadTime = allocatedTotal > 0 ? weighted / allocatedTotal : 0;
    return { allocatedTotal, remaining, totalFreight, weightedLeadTime, maxLead, cargoTotal };
  }

  // 刷新分配摘要条与两张指标卡
  function refreshSummary() {
    const m = computeSummary();
    let html = '<span>货物总量 <b>' + data.fmtNum(m.cargoTotal) + ' 吨</b></span>';
    if (m.cargoTotal <= 0) {
      html += '<span style="color:var(--gray-500)">未录入货物总量</span>';
    } else if (m.remaining > 0) {
      html += '<span>已分配 <b style="color:var(--color-warning)">' + data.fmtNum(m.allocatedTotal) + ' 吨</b></span>' +
        '<span>待分配 <b>' + data.fmtNum(m.remaining) + ' 吨</b></span>';
    } else if (m.remaining === 0) {
      html += '<span>已分配 <b style="color:var(--color-success)">' + data.fmtNum(m.allocatedTotal) + ' 吨</b></span>' +
        '<span style="color:var(--color-success)">已全部分配</span>';
    } else {
      html += '<span>已分配 <b style="color:var(--color-danger)">' + data.fmtNum(m.allocatedTotal) + ' 吨</b></span>' +
        '<span style="color:var(--color-danger)">超出 ' + data.fmtNum(-m.remaining) + ' 吨</span>';
    }
    els.planSummary.innerHTML = html;

    els.mFreight.textContent = m.totalFreight > 0 ? data.fmtMoney(m.totalFreight) : '—';
    els.mFreightNote.textContent = m.totalFreight > 0
      ? batches.length + ' 个批次 · 合计 ' + data.fmtNum(m.allocatedTotal) + ' 吨'
      : '暂无批次';
    els.mLead.textContent = m.weightedLeadTime > 0 ? m.weightedLeadTime.toFixed(1) : 0;
    els.mLeadNote.textContent = '加权平均 · 最长时效 ' + m.maxLead + ' 天';
  }

  /* ==================== 编辑 / 保存双态 ==================== */

  // 切换编辑态界面：编辑 / 保存按钮互换 + 添加批次按钮显隐
  function updateEditingUI() {
    document.querySelectorAll('.js-edit').forEach(el => { el.hidden = editing; });
    document.querySelectorAll('.js-save').forEach(el => { el.hidden = !editing; });
    // F4：「确认方案」仅在方案编制中（plan）且非编辑态可见（确认动作把状态推进到待确认）
    document.querySelectorAll('.js-confirm').forEach(el => { el.hidden = editing || order.status !== 'plan'; });
    els.btnAddBatch.hidden = !editing;
  }

  function enterEdit() {
    editing = true;
    renderBatches();
    updateEditingUI();
  }

  // 批次数据落库（保存 / 确认共用）：upsertPlan 整体替换该订单批次
  async function persistBatches() {
    const ok = await data.upsertPlan({
      orderId: id,
      batches: batches.map(b => ({
        batchNo: b.batchNo,
        qty: Number(b.qty) || 0,
        capacityId: b.capacityId || '',   // 关联③运力行（批次时效 / 单价联动来源）
        channelType: b.channelType,
        leadTime: Number(b.leadTime) || 0,
        price: Number(b.price) || 0,
        remark: b.remark || '',
      })),
      updatedAt: new Date().toISOString(),
    });
    if (ok) await ackStale();
    return ok;
  }

  // F8：批次数据已重新落库，视为对上游回改的核对确认（更新 staleAck 后守卫条过期提示消除）
  async function ackStale() {
    order.staleAck = Object.assign({}, order.staleAck, { plan: new Date().toISOString() });
    return data.patchOrder(id, { staleAck: order.staleAck });
  }

  // 保存方案（F4/P11 暂存语义）：仅写回批次数据，不改变订单状态
  // （写库失败 HZDB 已 toast：保留编辑态现场供重试，不切换报告态）
  async function savePlan() {
    if (!await persistBatches()) return;
    editing = false;
    renderBatches();
    refreshSummary();
    updateEditingUI();
    updateHeadStatus();
    showSaved();
  }

  // 确认方案（F4 拆分确认动作）：编辑态先落库 → 批次闸门校验（非空 / 单批次足量 / 与③运力分配一致 / 总量足额）
  // → 状态推进至「待确认」（确认即进入台账同步点；闸门不通过阻断，状态维持方案编制中）
  async function confirmPlan() {
    if (editing && !await persistBatches()) return;
    const v = data.validatePlanBatches(batches, order.cargoTotal, caps);
    if (!v.ok) { toast(v.reason, 'error'); return; }
    if (!await data.transitionStatus(id, 'pending_confirm', '当前操作员', 'transport', '运输方案确认')) return;
    order.status = 'pending_confirm';
    editing = false;
    renderBatches();
    refreshSummary();
    updateEditingUI();
    updateHeadStatus();
    showSaved();
  }

  /* ==================== 报告内容（屏幕态） ==================== */

  // 屏幕态键值对片段（strong 为 true 时值加粗）
  function kvScreen(label, value, strong) {
    return '<div><div class="k">' + label + '</div><div class="v"' + (strong ? ' style="font-weight:600"' : '') + '>' +
      data.esc(value || '—') + '</div></div>';
  }

  // 一、订单信息（12 项）
  function renderOrderKv() {
    els.orderKv.innerHTML =
      kvScreen('贸易商', order.trader) +
      (order.traderContact ? kvScreen('联系人', order.traderContact) : '') +
      (order.traderContactInfo ? kvScreen('联系方式', order.traderContactInfo) : '') +
      kvScreen('货物名称', order.cargoName) +
      kvScreen('货物总量', data.fmtNum(order.cargoTotal) + ' 吨', true) +
      kvScreen('货物单价', data.fmtMoney(order.cargoPrice) + ' /吨') +
      kvScreen('货物品质', order.cargoQuality) +
      kvScreen('来源矿山', order.mine) +
      kvScreen('运输船舶', order.vessel) +
      kvScreen('到达港口', order.destPort) +
      kvScreen('终端钢厂', data.customersDisplay(order.customers) || '—') +
      kvScreen('销售数量合计', data.fmtNum(data.customersTotalQty(order.customers)) + ' 吨', true);
  }

  // 二、港口信息（8 项；无港口数据时显示引导提示）
  function renderPortKv() {
    const port = data.getPort(id);
    const hasPort = !!(port && (port.portName || port.wharf || port.berth));
    if (!hasPort) {
      els.portKv.innerHTML = '<div style="grid-column:1/-1;display:flex;align-items:center;gap:12px;color:var(--gray-500);font-size:13px">' +
        '尚未录入港口信息<a href="order-port.html?id=' + encodeURIComponent(id) + '" style="color:var(--color-primary)">去录入 →</a></div>';
      return;
    }
    const cong = data.CONGESTION_OPTIONS.find(c => c.value === port.congestion);
    els.portKv.innerHTML =
      kvScreen('港口名称', port.portName) +
      kvScreen('拥堵状态', cong ? cong.label : '—') +
      kvScreen('作业效率', port.efficiency) +
      kvScreen('等待时间', port.waitHours ? data.fmtNum(port.waitHours) + ' 小时' : '—') +
      kvScreen('码头', port.wharf) +
      kvScreen('泊位', port.berth) +
      kvScreen('堆场', port.yard);
  }

  /* ==================== 运力信息表（屏幕态 + 打印共用） ==================== */

  function railRowsHtml(bestId) {
    const rails = caps.filter(c => c.channelType !== 'road');
    if (!rails.length) return '<tr><td colspan="9" style="text-align:center;color:var(--gray-500);padding:24px 0">尚未录入铁路运力</td></tr>';
    return rails.map(c =>
      '<tr>' +
        '<td>' + data.esc(data.channelLabel(c)) + (c.id === bestId ? ' <span class="cap-best">单价最低</span>' : '') + '</td>' +
        '<td>' + data.esc(c.origin || '—') + '</td>' +
        '<td>' + data.esc(c.transfer || '—') + '</td>' +
        '<td>' + data.esc(c.destination || '—') + '</td>' +
        '<td class="num">' + data.fmtNum(c.idleCapacity) + '</td>' +
        '<td class="num">' + data.fmtNum(c.plannedQty) + '</td>' +
        '<td class="num">' + (c.price > 0 ? data.fmtNum(c.price) : '—') + '</td>' +
        '<td class="num">' + data.fmtNum(c.leadTime) + '</td>' +
        '<td>' + data.esc(c.carrier || '—') + '</td>' +
      '</tr>'
    ).join('');
  }

  function roadRowsHtml(bestId) {
    const roads = caps.filter(c => c.channelType === 'road');
    if (!roads.length) return '<tr><td colspan="8" style="text-align:center;color:var(--gray-500);padding:24px 0">尚未录入公路运力</td></tr>';
    return roads.map(c =>
      '<tr>' +
        '<td>公路直达' + (c.id === bestId ? ' <span class="cap-best">单价最低</span>' : '') + '</td>' +
        '<td>' + data.esc(c.origin || '—') + '</td>' +
        '<td>' + data.esc(c.destination || '—') + '</td>' +
        '<td class="num">' + data.fmtNum(c.idleCapacity) + '</td>' +
        '<td class="num">' + data.fmtNum(c.plannedQty) + '</td>' +
        '<td class="num">' + (c.price > 0 ? data.fmtNum(c.price) : '—') + '</td>' +
        '<td class="num">' + data.fmtNum(c.leadTime) + '</td>' +
        '<td>' + data.esc(c.carrier || '—') + '</td>' +
      '</tr>'
    ).join('');
  }

  function renderCapacityTables() {
    // 全局唯一「单价最低」：跨铁路 / 公路全部运力行取最低单价行 id（「全链路成本最优」专属③智能方案口径）
    const bestId = bestPriceCapId(caps);
    els.railRows.innerHTML = railRowsHtml(bestId);
    els.roadRows.innerHTML = roadRowsHtml(bestId);
    renderCostHint();
  }

  /* ==================== 全链路成本提示（F4 扩展） ==================== */

  // 运力行中的最低单价行 id（价格>0 才参与；无有效价格返回 ''）
  function bestPriceCapId(list) {
    let best = null;
    list.forEach(c => {
      if (!(c.price > 0)) return;
      if (!best || c.price < best.price) best = c;
    });
    return best ? best.id : '';
  }

  // 批次制定提示：按运力单价升序推荐优先分配（替代人工逐通道比价）
  function renderCostHint() {
    const box = els.costHint;
    if (!box) return;
    const priced = caps.filter(c => c.price > 0).sort((a, b) => a.price - b.price);
    if (!priced.length) {
      box.hidden = true;
      box.innerHTML = '';
      return;
    }
    const best = priced[0];
    box.innerHTML = '单价最低通道：<strong>' + data.esc(data.channelLabel(best)) +
      '</strong>（' + data.fmtNum(best.price) + ' 元/吨' +
      (best.leadTime > 0 ? ' · 时效 ' + data.fmtNum(best.leadTime) + ' 天' : '') +
      '），建议批次优先分配；后续通道按单价升序依次为 ' +
      priced.slice(1, 3).map(c => data.esc(data.channelLabel(c)) + ' ' + data.fmtNum(c.price) + ' 元/吨').join('、') +
      (priced.length > 3 ? ' 等' : '') +
      '。口径说明：本提示按运力行单价排序，不含中转/短驳等全链路成本；全链路成本最优以订单录入页智能方案为准。';
    box.hidden = false;
  }

  /* ==================== 批次表渲染 ==================== */

  // 批次可编辑表：编辑态行内 input / select（时效 / 单价随所选运力行只读联动），报告态纯文本
  function renderBatches() {
    if (!batches.length) {
      els.batchRows.innerHTML = '<tr><td colspan="7" style="text-align:center;color:var(--gray-500);padding:24px 0">' +
        (editing ? '暂无批次，点击下方按钮添加' : '尚未制定运输批次') + '</td></tr>';
      return;
    }
    const opts = channelOptions();
    let html = '';
    batches.forEach((b, i) => {
      if (editing) {
        // 失效引用（运力行已删 / 变更）：插入回退选项提示重选，选中不改动批次
        let rowOpts = opts;
        if (!rowOpts.some(o => o.capacityId === b.capacityId)) {
          rowOpts = rowOpts.concat([{ capacityId: b.capacityId || '', type: b.channelType,
            label: channelTypeLabel(b.channelType) + '（运力已变更，请重选）' }]);
        }
        const selectOpts = rowOpts.map(o =>
          '<option value="' + o.capacityId + '"' + (o.capacityId === b.capacityId ? ' selected' : '') + '>' + data.esc(o.label) + '</option>'
        ).join('');
        html += '<tr data-bidx="' + i + '">' +
          '<td><span class="batch-no">' + b.batchNo + '</span></td>' +
          '<td class="num"><input type="number" class="field-input" data-bf="qty" value="' + (b.qty || 0) + '" min="0"></td>' +
          '<td><select class="field-input" data-bch>' + selectOpts + '</select></td>' +
          '<td class="num"><span class="batch-linked">' + data.fmtNum(b.leadTime) + '</span></td>' +
          '<td class="num"><span class="batch-linked">' + (b.price > 0 ? data.fmtNum(b.price) : '—') + '</span></td>' +
          '<td class="num" data-bsub>' + data.fmtMoney(b.qty * b.price) + '</td>' +
          '<td><button type="button" class="route-del" data-bdel title="删除该批次">✕</button></td>' +
        '</tr>';
      } else {
        html += '<tr data-bidx="' + i + '">' +
          '<td><span class="batch-no">' + b.batchNo + '</span></td>' +
          '<td class="num">' + data.fmtNum(b.qty) + '</td>' +
          '<td>' + data.esc(batchChannelLabel(b)) + '</td>' +
          '<td class="num">' + data.fmtNum(b.leadTime) + '</td>' +
          '<td class="num">' + (b.price > 0 ? data.fmtNum(b.price) : '—') + '</td>' +
          '<td class="num">' + data.fmtMoney(b.qty * b.price) + '</td>' +
          '<td></td>' +
        '</tr>';
      }
    });
    els.batchRows.innerHTML = html;
  }

  /* ==================== 状态徽标 ==================== */

  function updateHeadStatus() {
    const meta = data.STATUS_META[order.status];
    els.headStatus.textContent = meta ? meta.label : (order.status || '初始');
    if (meta) {
      els.headStatus.style.cssText = 'color:' + meta.color + ';background:' + meta.bg +
        ';padding:2px 8px;border-radius:4px;font-size:12px;font-weight:600';
    }
  }

  /* ==================== PDF 打印导出 ==================== */

  // 打印键值对片段（<b>label</b>value 连排，打印样式）
  function kv(label, value, strong) {
    return '<div><b>' + label + '</b>' + (strong ? '<strong>' : '') + data.esc(value || '—') + (strong ? '</strong>' : '') + '</div>';
  }

  // 构建打印报告：订单 / 港口 / 铁路 / 公路 / 运输方案五节
  function buildReport() {
    const m = computeSummary();
    els.rptSub.textContent = '订单编号：' + order.id + ' · 生成时间：' + data.fmtDate(new Date().toISOString());

    els.rptOrderKv.innerHTML =
      kv('贸易商', order.trader) +
      (order.traderContact ? kv('联系人', order.traderContact) : '') +
      (order.traderContactInfo ? kv('联系方式', order.traderContactInfo) : '') +
      kv('货物名称', order.cargoName) +
      kv('货物总量', data.fmtNum(order.cargoTotal) + ' 吨', true) +
      kv('货物单价', data.fmtMoney(order.cargoPrice) + ' /吨') +
      kv('货物品质', order.cargoQuality) +
      kv('来源矿山', order.mine) +
      kv('运输船舶', order.vessel) +
      kv('到达港口', order.destPort) +
      kv('终端钢厂', data.customersDisplay(order.customers) || '—') +
      kv('销售数量合计', data.fmtNum(data.customersTotalQty(order.customers)) + ' 吨', true);

    const port = data.getPort(id);
    const hasPort = !!(port && (port.portName || port.wharf || port.berth));
    els.rptPortBlock.hidden = !hasPort;
    if (hasPort) {
      const cong = data.CONGESTION_OPTIONS.find(c => c.value === port.congestion);
      els.rptPortKv.innerHTML =
        kv('港口名称', port.portName) +
        kv('拥堵状态', cong ? cong.label : '—') +
        kv('作业效率', port.efficiency) +
        kv('等待时间', port.waitHours ? data.fmtNum(port.waitHours) + ' 小时' : '—') +
        kv('码头', port.wharf) +
        kv('泊位', port.berth) +
        kv('堆场', port.yard);
    }

    els.rptRailRows.innerHTML = railRowsHtml();
    els.rptRoadRows.innerHTML = roadRowsHtml();

    els.rptBatchRows.innerHTML = batches.length
      ? batches.map(b =>
          '<tr>' +
            '<td>' + b.batchNo + '</td>' +
            '<td>' + data.fmtNum(b.qty) + '</td>' +
            '<td>' + data.esc(batchChannelLabel(b)) + '</td>' +
            '<td>' + data.fmtNum(b.leadTime) + '</td>' +
            '<td>' + (b.price > 0 ? data.fmtNum(b.price) : '—') + '</td>' +
            '<td>' + data.fmtMoney(b.qty * b.price) + '</td>' +
          '</tr>'
        ).join('')
      : '<tr><td colspan="6" style="text-align:center">暂无运输批次</td></tr>';

    els.rptMetrics.innerHTML =
      '<div class="rpt-metric">' +
        '<div class="m-label">运输总价</div>' +
        '<div class="m-value">' + (m.totalFreight > 0 ? data.fmtMoney(m.totalFreight) : '—') + '</div>' +
        '<div style="font-size:12px;color:#86909C;margin-top:2px">' + batches.length + ' 个批次 · 合计 ' + data.fmtNum(m.allocatedTotal) + ' 吨</div>' +
      '</div>' +
      '<div class="rpt-metric">' +
        '<div class="m-label">预计时效</div>' +
        '<div class="m-value">' + (m.weightedLeadTime > 0 ? m.weightedLeadTime.toFixed(1) : 0) + ' 天</div>' +
        '<div style="font-size:12px;color:#86909C;margin-top:2px">加权平均 · 最长时效 ' + m.maxLead + ' 天</div>' +
      '</div>';
  }

  // 下载 PDF：构建报告 + 触发打印（基于内存模型，不额外写入存储）
  function downloadPdf() {
    buildReport();
    window.print();
  }

  /* ==================== 事件委托与初始化 ==================== */

  function init() {
    // 批次数字字段行内编辑
    document.addEventListener('input', e => {
      const t = e.target;
      if (!t.matches || !t.matches('[data-bf]')) return;
      const tr = t.closest('[data-bidx]');
      if (!tr) return;
      setBatch(Number(tr.dataset.bidx), t.dataset.bf, t.value);
    });

    // 批次通道切换（按 capacityId 联动时效 / 单价）
    document.addEventListener('change', e => {
      const t = e.target;
      if (!t.matches || !t.matches('[data-bch]')) return;
      const tr = t.closest('[data-bidx]');
      if (!tr) return;
      onBatchChannelChange(Number(tr.dataset.bidx), t.value);
    });

    document.addEventListener('click', e => {
      const del = e.target.closest('[data-bdel]');
      if (del) {
        const tr = del.closest('[data-bidx]');
        if (tr) removeBatch(Number(tr.dataset.bidx));
        return;
      }
      if (e.target.closest('#btn-add-batch')) { addBatch(); return; }
      if (e.target.closest('.js-edit')) { enterEdit(); return; }
      if (e.target.closest('.js-save')) { savePlan(); return; }
      if (e.target.closest('.js-confirm')) { confirmPlan(); return; }
      if (e.target.closest('.js-pdf')) { downloadPdf(); return; }
    });

    els.headMono.textContent = order.id;
    updateHeadStatus();

    els.btnPrev.href = 'order-capacity.html?id=' + encodeURIComponent(id);
    els.stepBackForm.href = 'order-new.html?id=' + encodeURIComponent(id);
    els.stepBackPort.href = 'order-port.html?id=' + encodeURIComponent(id);
    els.stepBackCapacity.href = 'order-capacity.html?id=' + encodeURIComponent(id);
    els.btnDetail.href = 'order-detail.html?id=' + encodeURIComponent(id);

    renderOrderKv();
    renderPortKv();
    renderCapacityTables();
    renderBatches();
    refreshSummary();
    updateEditingUI();

    els.missing.hidden = true;
    els.steps.hidden = false;
    els.head.hidden = false;
    els.orderSection.hidden = false;
    els.portSection.hidden = false;
    els.railSection.hidden = false;
    els.roadSection.hidden = false;
    els.planSection.hidden = false;
    els.footer.hidden = false;
  }

  // F3 环节准入软守卫 + F8 上游回改失效提示（软提示，不阻断操作）
  function showGuard() {
    let html = '';
    // F8：上游回改（吨数/港口/目的地）晚于本环节核对确认时间 → 提示核对
    const stale = order.staleDownstream;
    const ackAt = order.staleAck && order.staleAck.plan;
    if (stale && stale.at && (!ackAt || new Date(stale.at) > new Date(ackAt))) {
      const fields = Array.isArray(stale.fields) && stale.fields.length ? stale.fields.join('、') : '关键字段';
      html += '<div class="guard-row"><span>上游订单信息已修改（' + data.esc(fields) + '），本环节批次数据可能过期，请核对后重新保存。</span></div>';
    }
    if (order.status !== 'plan') {
      const stages = {
        draft: 'order-new.html', port: 'order-port.html',
        capacity: 'order-capacity.html', plan: 'order-plan.html',
      };
      const meta = data.STATUS_META[order.status];
      const label = meta ? meta.label : order.status;
      const link = stages[order.status]
        ? '<a href="' + stages[order.status] + '?id=' + encodeURIComponent(id) + '">前往该环节 →</a>'
        : '<a href="order-detail.html?id=' + encodeURIComponent(id) + '">查看订单详情 →</a>';
      html += '<div class="guard-row"><span>当前订单状态为「' + data.esc(label) + '」，与本环节不匹配，建议先完成对应环节再操作本页。</span>' + link + '</div>';
    }
    const bar = document.getElementById('guard-bar');
    if (bar) {
      if (html) { bar.innerHTML = html; bar.hidden = false; }
      else bar.hidden = true;
    }
  }

  // ===== 异步启动：待数据基座就绪后装载数据、绑定事件并渲染 =====
  async function boot() {
    await HZDB.ready();
    loadData();

    // 订单不存在：仅展示空状态，不绑定后续事件
    if (!order) {
      els.missing.hidden = false;
      return;
    }

    showGuard();
    init();
  }
  boot().catch(err => console.error('运输方案页初始化失败：', err));
})();
