// ===== order-capacity 模块脚本（订单管理 · 运力方案页）=====
// 复刻 hongze_demo CapacityFormPage：铁路直达 / 公铁联运 / 公路直达三通道运力编辑
// + 四态货物分配指标 + 运输组织方案 PDF 报告 + 完成方案浮层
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
  const ON = window.HZOrderNewData;   // 组合→运力行唯一映射（与建单预填同源）
  const $ = id => document.getElementById(id);
  const els = {
    missing: $('missing'),
    steps: $('steps'),
    stepBackForm: $('step-back-form'),
    stepBackPort: $('step-back-port'),
    head: $('head'),
    headMono: $('head-mono'),
    headCargo: $('head-cargo'),
    savedTip: $('saved-tip'),
    metrics: $('metrics'),
    mFreight: $('m-freight'),
    mFreightNote: $('m-freight-note'),
    mLead: $('m-lead'),
    mAlloc: $('m-alloc'),
    allocBar: $('alloc-bar'),
    allocFill: $('alloc-fill'),
    mAllocNote: $('m-alloc-note'),
    mIdle: $('m-idle'),
    mIdleNote: $('m-idle-note'),
    railSection: $('rail-section'),
    directList: $('direct-list'),
    transitList: $('transit-list'),
    countDirect: $('count-direct'),
    countTransit: $('count-transit'),
    roadSection: $('road-section'),
    smartSection: $('smart-section'),
    ratioSection: $('ratio-section'),
    roadList: $('road-list'),
    countRoad: $('count-road'),
    footer: $('footer'),
    btnPrev: $('btn-prev'),
    btnDetail: $('btn-detail'),
    btnGotoDetail: $('btn-goto-detail'),
    btnGotoPlan: $('btn-goto-plan'),
    doneMask: $('done-mask'),
    doneMono: $('done-mono'),
    rptSub: $('rpt-sub'),
    rptOrderKv: $('rpt-order-kv'),
    rptPortBlock: $('rpt-port-block'),
    rptPortKv: $('rpt-port-kv'),
    rptRailH: $('rpt-h-rail'),
    rptRailRows: $('rpt-rail-rows'),
    rptRoadH: $('rpt-h-road'),
    rptRoadRows: $('rpt-road-rows'),
    rptMetricH: $('rpt-h-metric'),
    rptMetrics: $('rpt-metrics'),
    toast: $('toast'),
  };

  const id = new URLSearchParams(location.search).get('id') || '';
  let order = null;   // 当前流程订单（loadData 装载）

  // 装载数据：订单 + 已有运力记录（须在 HZDB.ready 之后调用）
  function loadData() {
    order = id ? data.getOrder(id) : undefined;
    // 先用订单快照兜底，随后 refreshSmartChannels 以实时模块价格重算（消除过期快照）
    smartChannels = (order && order.smartPlan
      && Array.isArray(order.smartPlan.channels)) ? order.smartPlan.channels : [];
    // 恢复订单保存的比例配置（缺省/损坏/合计≠100 时回退默认均分）
    ratioCfg = loadRatioConfig();
    loadCapacities();
    // 认领已由建单预填的运力行（携 chanId），避免智能面板重复导入
    [].concat(allRows()).forEach(r => {
      if (r.chanId) importedChanIds[r.chanId] = true;
    });
  }

  /* ==================== 通用提示 ==================== */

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
    savedTimer = setTimeout(() => { els.savedTip.hidden = true; }, 1500);
  }

  /* ==================== 草稿自动保存（800ms 防抖） ==================== */

  let autoSaveTimer = null;
  function scheduleAutoSave() {
    clearTimeout(autoSaveTimer);
    autoSaveTimer = setTimeout(async () => {
      // 落库失败（HZDB 已 toast）：不提示「已保存」，待下次输入重试
      if (!await saveAll()) return;
      showSaved();
    }, 800);
  }

  /* ==================== 三通道运力模型 ==================== */

  // 通道模型底座：结构/计价/能力标准的唯一来源
  const M = window.HZChannelModel;

  // 通道规格表（单一来源）：列表容器 / 名称前缀 / 主题色 / 字段顺序 / 通道类型
  // 原 directs+transits+roads 三份工厂与 {kind:list} 查表统一收敛到此
  const KINDS = {
    direct: {
      list: [], el: els.directList, count: els.countDirect,
      name: '铁路直达路线', color: data.CHANNEL_META.rail_direct.color,
      channelType: 'rail_direct',
      fields: ['origin', 'destination', 'idleCapacity', 'plannedQty', 'price', 'leadTime', 'carrier'],
    },
    transit: {
      list: [], el: els.transitList, count: els.countTransit,
      name: '公铁联运路线', color: data.CHANNEL_META.rail_transit.color,
      channelType: 'rail_transit',
      fields: ['origin', 'transfer', 'destination', 'idleCapacity', 'plannedQty', 'price', 'leadTime', 'carrier', 'roadCarrier'],
    },
    road: {
      list: [], el: els.roadList, count: els.countRoad,
      name: '公路路线', color: data.CHANNEL_META.road.color,
      channelType: 'road',
      fields: ['origin', 'destination', 'idleCapacity', 'plannedQty', 'price', 'leadTime', 'carrier'],
    },
  };

  // 空白行工厂（统一）：仅中转行携带 transfer/roadCarrier
  // F5：起终点默认绑定订单（起=到达港口，终=目的地钢厂/堆场），用户仍可修改
  function makeRow(kind, transfer) {
    const row = {
      id: data.genCapacityId(), channelType: KINDS[kind].channelType,
      origin: (order && order.destPort) || '',
      destination: (order && order.destination ? (order.destination.steel || order.destination.yard) : '') || '',
      idleCapacity: 0, plannedQty: 0, price: 0, leadTime: 0, carrier: '',
    };
    if (kind === 'transit') { row.transfer = transfer || ''; row.roadCarrier = ''; }
    return row;
  }

  // 加载已有运力记录：空则各补一条空白行；旧固定中转站类型归一为 rail_transit
  function loadCapacities() {
    const list = data.listCapacities(id);
    if (!list.length) {
      KINDS.direct.list.push(makeRow('direct'));
      KINDS.transit.list.push(makeRow('transit'));
      KINDS.road.list.push(makeRow('road'));
      return;
    }
    list.forEach(c => {
      if (c.channelType === 'road') {
        KINDS.road.list.push(Object.assign(makeRow('road'), c));
      } else if (c.channelType === 'rail_direct') {
        KINDS.direct.list.push(Object.assign(makeRow('direct'), c));
      } else {
        // 兼容旧数据：rail_caozhuang / rail_xingtai 迁移为 rail_transit + transfer
        const transfer = c.transfer
          || (c.channelType === 'rail_caozhuang' ? '曹庄镇站' : c.channelType === 'rail_xingtai' ? '邢台南站' : '');
        KINDS.transit.list.push(Object.assign(makeRow('transit', transfer), c, { channelType: 'rail_transit', transfer }));
      }
    });
  }

  // 全部运力行（按 直达 → 联运 → 公路 顺序）
  function allRows() {
    return KINDS.direct.list.concat(KINDS.transit.list, KINDS.road.list);
  }

  /* ==================== 行渲染 ==================== */

  // 数字字段（Number 化处理）
  const NUM_FIELDS = ['idleCapacity', 'plannedQty', 'price'];

  // 字段标签
  function fieldLabel(kind, f) {
    switch (f) {
      case 'origin': return kind === 'direct' ? '起点站' : '起点';
      case 'destination': return kind === 'direct' ? '终点站' : '终点';
      case 'transfer': return '中转节点';
      case 'idleCapacity': return '运力（吨/天）';
      case 'plannedQty': return '计划运输货物量（吨）';
      case 'price': return kind === 'direct' ? '单位运费（元/吨）' : '单位运输价格（元/吨）';
      case 'leadTime': return '运输时效（天）';
      case 'carrier': return kind === 'road' ? '承运商' : '铁路承运商';
      case 'roadCarrier': return '公路承运商';
      default: return f;
    }
  }

  // 搜索下拉配置：候选 / 占位提示 / 自定义占位（非下拉字段返回 null）
  function fieldConf(kind, f) {
    if (kind === 'direct') {
      if (f === 'origin') return { options: data.RAIL_STATION_OPTIONS, ph: '如：黄骅站', other: '如：黄骅站' };
      if (f === 'destination') return { options: data.RAIL_STATION_OPTIONS, ph: '如：邯郸站', other: '如：邯郸站' };
      if (f === 'carrier') return { options: data.RAIL_CARRIERS, ph: '请选择', other: '如：中铁快运' };
      return null;
    }
    if (f === 'transfer') return { options: data.TRANSFER_OPTIONS, ph: '请选择', other: '如：邢台东站' };
    if (f === 'origin') return { options: data.ROAD_LOCATION_OPTIONS, ph: '如：黄骅港', other: '如：黄骅港散货码头' };
    if (f === 'destination') {
      return kind === 'road'
        ? { options: data.ROAD_LOCATION_OPTIONS, ph: '如：邯郸武安钢厂', other: '如：邯郸武安钢厂' }
        : { options: data.ROAD_LOCATION_OPTIONS, ph: '如：邯郸钢厂', other: '如：武安保税物流园' };
    }
    if (f === 'carrier' || f === 'roadCarrier') return { options: data.ROAD_CARRIERS, ph: '请选择', other: '如：万合集团' };
    return null;
  }

  // 数字字段占位提示
  function numPlaceholder(kind, f) {
    if (f === 'idleCapacity') return kind === 'road' ? '如：2000' : '如：5000';
    if (f === 'plannedQty') return kind === 'road' ? '如：8000' : '如：10000';
    return kind === 'road' ? '如：90' : '如：65';
  }

  // 运输时效自动计算：⌈计划运量 ÷ 运力⌉（规则与最小 1 天口径见通道模型底座）
  function calcLeadTime(r) {
    return M.leadTime(r.plannedQty, r.idleCapacity);
  }

  // 渲染单字段 HTML：数字输入 / 只读时效 / 搜索下拉
  function fieldHtml(kind, f, r) {
    const label = '<label class="field-label">' + fieldLabel(kind, f) + '</label>';
    if (f === 'leadTime') {
      return (
        '<div class="field">' + label +
          '<input type="text" class="field-input" data-lead="' + r.id + '" value="' + (r.leadTime || 0) + '" readonly style="background:var(--gray-200);color:var(--gray-500)" />' +
          '<div class="hint">' + (kind === 'direct' ? '自动计算：计划运输量 ÷ 运力' : '自动计算') + '</div>' +
        '</div>'
      );
    }
    if (NUM_FIELDS.indexOf(f) !== -1) {
      return (
        '<div class="field">' + label +
          '<input type="number" class="field-input" data-f="' + f + '" data-row="' + r.id + '" value="' + (r[f] || 0) + '" placeholder="' + numPlaceholder(kind, f) + '" />' +
        '</div>'
      );
    }
    const conf = fieldConf(kind, f);
    return (
      '<div class="field">' + label +
        '<div class="ss">' +
          '<input type="text" class="field-input ss-input" data-f="' + f + '" data-row="' + r.id + '" placeholder="' + conf.ph + '" autocomplete="off" />' +
          '<div class="ss-panel" data-ss-panel></div>' +
        '</div>' +
      '</div>'
    );
  }

  // 渲染单行 HTML：内联左边框标识通道色 + 行头序号圆块（首行不提供删除按钮）
  function rowHtml(kind, r, idx) {
    const meta = KINDS[kind];
    const fields = meta.fields.map(f => fieldHtml(kind, f, r)).join('');
    const del = idx > 0 ? '<button type="button" class="route-del" data-del title="删除该路线">✕</button>' : '';
    return (
      '<div class="route-row" data-row="' + r.id + '" style="border-left:3px solid ' + meta.color + '">' +
        '<div class="route-head">' +
          '<span style="width:22px;height:22px;border-radius:6px;background:' + meta.color + ';color:#fff;font-size:12px;font-weight:600;display:inline-flex;align-items:center;justify-content:center">' + (idx + 1) + '</span>' +
          '<span>' + meta.name + ' ' + (idx + 1) + '</span>' +
          del +
        '</div>' +
        '<div class="fgrid cols-3">' + fields + '</div>' +
      '</div>'
    );
  }

  // 渲染某一通道列表：重建 DOM → 回填下拉值 → 绑定搜索下拉 → 刷新折叠计数
  function renderList(kind) {
    const rows = KINDS[kind].list;
    const container = KINDS[kind].el;
    container.innerHTML = rows.map((r, i) => rowHtml(kind, r, i)).join('');

    container.querySelectorAll('.ss-input').forEach(input => {
      const found = rowById(input.dataset.row);
      if (!found) return;
      const v = found.row[input.dataset.f];
      if (v) input.value = v;
      wireSearchSelect(
        input.parentElement.querySelector('[data-ss-panel]'),
        fieldConf(found.kind, input.dataset.f),
        () => setRow(input.dataset.row, input.dataset.f, input.value)
      );
    });

    refreshCounts();
  }

  /* ==================== 搜索下拉（原生实现，含"其他"自定义选项） ==================== */

  // 与 order-form.js setupSearchSelect 同源：动态行场景改为 onPick 回调，
  // 面板收起由全局 click 委托统一处理（避免每次重渲染重复绑定 document 监听）
  function wireSearchSelect(panel, conf, onPick) {
    const input = panel.parentElement.querySelector('.ss-input');

    function renderPanel(keyword) {
      const q = (keyword || '').trim().toLowerCase();
      const list = conf.options.filter(o => !q || o.toLowerCase().indexOf(q) !== -1);
      let html = list.map(o =>
        '<div class="ss-option" data-value="' + data.esc(o) + '">' + data.esc(o) + '</div>'
      ).join('');
      if (!list.length) {
        html += '<div class="ss-option" style="color:var(--gray-400);cursor:default">无匹配项</div>';
      }
      html += '<div class="ss-option custom" data-other>其他：' + data.esc(conf.other) + '</div>';
      panel.innerHTML = html;
    }

    // "其他"自定义输入模式：面板切换为输入框 + 确定
    function renderCustom() {
      panel.innerHTML =
        '<div style="display:flex;gap:8px;padding:8px">' +
          '<input class="field-input ss-custom-input" placeholder="' + data.esc(conf.other) + '" maxlength="50" style="flex:1" />' +
          '<button type="button" class="btn-primary btn-sm ss-custom-ok">确定</button>' +
        '</div>';
      const ci = panel.querySelector('.ss-custom-input');
      ci.focus();
      ci.addEventListener('keydown', e => {
        if (e.key === 'Enter') setCustom(ci.value);
      });
      panel.querySelector('.ss-custom-ok').addEventListener('click', () => setCustom(ci.value));
    }

    function setCustom(v) {
      v = v.trim();
      if (!v) return;
      input.value = v;
      panel.classList.remove('open');
      onPick();
    }

    input.addEventListener('focus', () => {
      renderPanel(input.value);
      panel.classList.add('open');
    });

    panel.addEventListener('click', e => {
      const opt = e.target.closest('[data-value]');
      if (opt) {
        input.value = opt.dataset.value;
        panel.classList.remove('open');
        onPick();
        return;
      }
      if (e.target.closest('[data-other]')) renderCustom();
    });
  }

  /* ==================== 行数据操作 ==================== */

  // 按行 id 查找所属通道与行对象
  function rowById(rid) {
    const kinds = Object.keys(KINDS);
    for (let i = 0; i < kinds.length; i++) {
      const kind = kinds[i];
      const row = KINDS[kind].list.find(r => r.id === rid);
      if (row) return { row, kind };
    }
    return null;
  }

  // 更新行字段：数字字段 Number 化；时效自动计算并直更只读框；不重渲染（避免输入中断）
  function setRow(rid, f, v) {
    const found = rowById(rid);
    if (!found) return;
    const row = found.row;
    row[f] = NUM_FIELDS.indexOf(f) !== -1 ? (Number(v) || 0) : v;
    row.leadTime = calcLeadTime(row);
    const leadInput = document.querySelector('[data-lead="' + rid + '"]');
    if (leadInput) leadInput.value = row.leadTime;
    refreshMetrics();
    scheduleAutoSave();
  }

  // 添加路线行
  function addRow(kind) {
    KINDS[kind].list.push(makeRow(kind));
    renderList(kind);
    refreshMetrics();
    scheduleAutoSave();
  }

  // 删除路线行（首行不提供删除按钮，仅处理 idx > 0 的删除）
  function removeRow(kind, rid) {
    const rows = KINDS[kind].list;
    const idx = rows.findIndex(r => r.id === rid);
    if (idx === -1) return;
    rows.splice(idx, 1);
    renderList(kind);
    refreshMetrics();
    scheduleAutoSave();
  }

  // 折叠头路线计数
  function refreshCounts() {
    els.countDirect.textContent = KINDS.direct.list.length + ' 条';
    els.countTransit.textContent = KINDS.transit.list.length + ' 条';
    els.countRoad.textContent = KINDS.road.list.length + ' 条';
  }

  /* ==================== 核心指标 ==================== */

  // 汇总计算：总运费 / 已分配量 / 分通道闲置运力 / 关键路径时效 / 分配状态四态
  function computeMetrics() {
    const all = allRows();
    let totalFreight = 0;
    let allocatedQty = 0;
    let railIdle = 0;
    let roadIdle = 0;
    let maxLead = 0;
    all.forEach(r => {
      if (r.plannedQty > 0 && r.price > 0) totalFreight += r.plannedQty * r.price;
      if (r.plannedQty > 0) allocatedQty += r.plannedQty;
      if (r.idleCapacity > 0) {
        if (r.channelType === 'road') roadIdle += r.idleCapacity;
        else railIdle += r.idleCapacity;
      }
      if (r.leadTime > maxLead) maxLead = r.leadTime;
    });
    const cargoTotal = Number(order.cargoTotal) || 0;
    const unallocated = cargoTotal - allocatedQty;
    const rate = cargoTotal > 0 ? Math.min(100, Math.round(allocatedQty / cargoTotal * 100)) : 0;
    const status = cargoTotal <= 0 ? 'empty' : unallocated > 0 ? 'warning' : unallocated === 0 ? 'success' : 'over';
    return { totalFreight, allocatedQty, railIdle, roadIdle, maxLead, cargoTotal, unallocated, rate, status };
  }

  // 分配状态配色（作用指标值与提示文字）
  const ALLOC_COLOR = {
    empty: 'var(--gray-400)',
    warning: 'var(--color-warning)',
    success: 'var(--color-success)',
    over: 'var(--color-danger)',
  };

  // 分配状态四态文案
  function allocNote(m) {
    if (m.status === 'empty') return '请先录入货物总量';
    if (m.status === 'warning') return '已分配 ' + data.fmtNum(m.allocatedQty) + ' / ' + data.fmtNum(m.cargoTotal) + ' 吨 · 待分配 ' + data.fmtNum(m.unallocated) + ' 吨';
    if (m.status === 'success') return '已全部分配 · ' + data.fmtNum(m.cargoTotal) + ' 吨';
    return '超分配 ' + data.fmtNum(-m.unallocated) + ' 吨';
  }

  // 刷新四张指标卡
  function refreshMetrics() {
    const m = computeMetrics();
    els.mFreight.textContent = m.totalFreight > 0 ? data.fmtMoney(m.totalFreight) : '—';
    els.mFreightNote.textContent = m.totalFreight > 0
      ? '共 ' + allRows().length + ' 条通道'
      : '未填写运输量';
    els.mLead.textContent = m.maxLead;
    els.mAlloc.innerHTML = m.rate + '<span class="unit">%</span>';
    els.mAlloc.style.color = ALLOC_COLOR[m.status];
    els.allocBar.className = 'alloc-bar' + (m.status === 'success' ? ' ok' : m.status === 'over' ? ' over' : '');
    els.allocFill.style.width = m.rate + '%';
    els.mAllocNote.textContent = allocNote(m);
    els.mAllocNote.style.color = ALLOC_COLOR[m.status];
    els.mIdle.textContent = m.railIdle + m.roadIdle;
    els.mIdleNote.textContent = '铁路 ' + data.fmtNum(m.railIdle) + ' · 公路 ' + data.fmtNum(m.roadIdle);
  }

  /* ==================== 运力分配比例（生成运力行统一规则） ==================== */

  // 各方式占比（整数 %）：生成运力行 / 重算运量的唯一口径，Σ 须恰好 100 方可生成。
  // 持久化在订单 capacityRatios 字段（防抖 patchOrder），重进页面自动恢复。
  let ratioCfg = Object.assign({}, data.CAPACITY_RATIO_DEFAULT);
  const RATIO_KEYS = data.RATIO_KEYS;
  const ratioLabel = k => (data.CHANNEL_GROUP_META[k] || {}).label || k;

  // 组合通道类型兜底解析（channelType 缺失时按 mode 归类）
  function comboType(chan) {
    return chan.channelType || (chan.mode === 'road_direct' ? 'road'
      : (chan.mode === 'rail_transit' ? 'rail_transit' : 'rail_direct'));
  }

  // 读取订单保存的比例配置：缺省 / 结构损坏 / 合计≠100 时回退默认均分
  function loadRatioConfig() {
    const raw = order && order.capacityRatios;
    const cfg = {};
    let valid = !!(raw && typeof raw === 'object' && !Array.isArray(raw));
    let sum = 0;
    RATIO_KEYS.forEach(k => {
      const v = valid ? Math.round(Number(raw[k])) : NaN;
      if (!Number.isFinite(v) || v < 0 || v > 100) { valid = false; cfg[k] = 0; }
      else { cfg[k] = v; sum += v; }
    });
    return (valid && sum === 100) ? cfg : Object.assign({}, data.CAPACITY_RATIO_DEFAULT);
  }

  // 方式占比对应的货量预览（1 位小数，方式级合计）
  function previewQty(k) {
    const cargo = Number(order.cargoTotal) || 0;
    return Math.round(cargo * (Number(ratioCfg[k]) || 0) / 100 * 10) / 10;
  }

  // 生成 / 重算前置闸门：订单货量有效 + 占比合计严格 100%（未满足禁止生成，附明确提示）
  function ratioGate() {
    if (!(Number(order.cargoTotal) > 0)) {
      return { ok: false, reason: '订单货量无效，无法按比例生成运力行' };
    }
    const sum = RATIO_KEYS.reduce((s, k) => s + (Number(ratioCfg[k]) || 0), 0);
    if (sum !== 100) {
      return { ok: false, reason: '运力分配比例合计为 ' + sum + '%，必须等于 100% 后才能生成运力行' };
    }
    return { ok: true, reason: '', pct: ratioCfg };
  }

  // 占比配置持久化（防抖）：随订单保存，页面重进恢复
  let ratioSaveTimer = null;
  function scheduleRatioSave() {
    clearTimeout(ratioSaveTimer);
    ratioSaveTimer = setTimeout(async () => {
      await data.patchOrder(id, { capacityRatios: Object.assign({}, ratioCfg) });
    }, 800);
  }

  // 智能卡片占比标签文本（0% 方式不可生成）
  function ratioTagText(k) {
    const pct = Number(ratioCfg[k]) || 0;
    return pct > 0 && Number(order.cargoTotal) > 0
      ? '占比 ' + pct + '% · ≈' + data.fmtNum(previewQty(k)) + ' 吨'
      : '占比 0% · 不可生成';
  }

  // 按比例重算的汇总文本（仅列占比 > 0 的方式）
  function ratioSummaryText() {
    return RATIO_KEYS
      .filter(k => ratioCfg[k] > 0)
      .map(k => ratioLabel(k) + ' ' + data.fmtNum(previewQty(k)) + ' 吨')
      .join(' · ');
  }

  // 全局按比例重算：以 ratioCfg + 订单货量为唯一口径重写全部运力行 plannedQty，
  // 同型多行均摊（末行吸收余量），合计恰好等于货量 —— 杜绝总货运量占比超 100%
  function applyRatioAllocation() {
    const res = data.distributeCapacityByRatio(allRows(), ratioCfg, order.cargoTotal);
    if (!res.ok) { toast(res.reason, 'error'); return false; }
    allRows().forEach(r => { r.plannedQty = res.qtyById[r.id]; });
    renderList('direct');
    renderList('transit');
    renderList('road');
    refreshMetrics();
    return true;
  }

  // 比例配置面板：一次性渲染（输入框不随操作重建，避免打断编辑），操作按钮即时生效
  function renderRatioSection() {
    const box = els.ratioSection;
    if (!box) return;
    const grid = RATIO_KEYS.map(k => {
      const meta = data.CHANNEL_GROUP_META[k] || {};
      return '<div class="ratio-item" style="border-left:3px solid ' + (meta.color || 'var(--gray-400)') + '">' +
        '<div class="ratio-name">' + data.esc(ratioLabel(k)) + '</div>' +
        '<div class="ratio-input-wrap">' +
          '<input type="number" class="ratio-input" min="0" max="100" step="1" data-ratio="' + k + '" value="' + ratioCfg[k] + '" />' +
          '<span class="ratio-pct">%</span>' +
        '</div>' +
        '<div class="ratio-qty" data-ratio-qty="' + k + '">—</div>' +
        '</div>';
    }).join('');
    box.innerHTML = '<div class="panel-head">' +
      '<span class="panel-title">运力分配比例</span>' +
      '<span class="panel-sub">生成运力行 / 重算运量时按各方式占比分配货量 · 占比合计须等于 100% 方可生成</span>' +
      '</div>' +
      '<div class="ratio-grid">' + grid + '</div>' +
      '<div class="ratio-ops">' +
        '<span class="ratio-sum" id="ratio-sum"></span>' +
        '<span class="ratio-flex"></span>' +
        '<button type="button" class="btn-ghost btn-sm" id="ratio-equal" title="在当前占比 > 0 的方式之间均分">一键均分</button>' +
        '<button type="button" class="btn-ghost btn-sm" id="ratio-reset" title="恢复默认规则：三种方式均分">重置</button>' +
        '<button type="button" class="btn-primary btn-sm" id="ratio-apply">按比例重算运力行</button>' +
      '</div>';
    box.hidden = false;

    box.querySelectorAll('.ratio-input').forEach(input => {
      input.addEventListener('input', () => {
        const k = input.getAttribute('data-ratio');
        let v = Math.round(Number(input.value));
        if (!Number.isFinite(v) || v < 0) v = 0;
        if (v > 100) v = 100;
        ratioCfg[k] = v;
        refreshRatioPanel();
        scheduleRatioSave();
      });
      input.addEventListener('blur', () => { input.value = ratioCfg[input.getAttribute('data-ratio')]; });
    });

    // 一键均分：在占比 > 0 的方式间均分（保留停用状态；全部为 0 时回退全部均分）
    box.querySelector('#ratio-equal').addEventListener('click', () => {
      const enabled = RATIO_KEYS.filter(k => ratioCfg[k] > 0);
      const useKeys = enabled.length ? enabled : RATIO_KEYS.slice();
      const base = Math.floor(100 / useKeys.length);
      const rem = 100 - base * useKeys.length;
      RATIO_KEYS.forEach(k => { ratioCfg[k] = 0; });
      useKeys.forEach((k, i) => { ratioCfg[k] = base + (i < rem ? 1 : 0); });
      syncRatioInputs();
      refreshRatioPanel();
      scheduleRatioSave();
      toast('已在 ' + useKeys.length + ' 种启用方式间均分占比');
    });

    // 重置：恢复默认规则（三种方式均分，首位补余）
    box.querySelector('#ratio-reset').addEventListener('click', () => {
      Object.assign(ratioCfg, data.CAPACITY_RATIO_DEFAULT);
      syncRatioInputs();
      refreshRatioPanel();
      scheduleRatioSave();
      toast('已恢复默认分配比例（' + RATIO_KEYS.map(k => ratioLabel(k) + ' ' + ratioCfg[k] + '%').join(' / ') + '）');
    });

    // 按比例重算：把当前占比应用到全部既有运力行（无需再点生成）
    box.querySelector('#ratio-apply').addEventListener('click', () => {
      const gate = ratioGate();
      if (!gate.ok) { toast(gate.reason, 'error'); return; }
      if (!applyRatioAllocation()) return;
      scheduleAutoSave();
      toast('已按比例重算运力行：' + ratioSummaryText());
    });

    refreshRatioPanel();
  }

  // 刷新面板与关联展示：合计徽章 / 每方式预览吨数 / 智能卡片占比标签（定向更新，不重建输入框）
  function refreshRatioPanel() {
    const sum = RATIO_KEYS.reduce((s, k) => s + (Number(ratioCfg[k]) || 0), 0);
    const sumEl = document.getElementById('ratio-sum');
    if (sumEl) {
      sumEl.textContent = sum === 100 ? '合计 100% ✓' : '合计 ' + sum + '% · 须等于 100% 方可生成';
      sumEl.classList.toggle('ok', sum === 100);
      sumEl.classList.toggle('bad', sum !== 100);
    }
    RATIO_KEYS.forEach(k => {
      const qtyEl = document.querySelector('[data-ratio-qty="' + k + '"]');
      if (qtyEl) {
        qtyEl.textContent = ratioCfg[k] > 0 && Number(order.cargoTotal) > 0
          ? '≈ ' + data.fmtNum(previewQty(k)) + ' 吨'
          : '不参与分配';
      }
      document.querySelectorAll('[data-ratio-tag="' + k + '"]').forEach(el => {
        el.textContent = ratioTagText(k);
        el.classList.toggle('ratio-zero', !(ratioCfg[k] > 0));
      });
    });
  }

  function syncRatioInputs() {
    const box = els.ratioSection;
    if (!box) return;
    box.querySelectorAll('.ratio-input').forEach(input => {
      input.value = ratioCfg[input.getAttribute('data-ratio')];
    });
  }

  /* ==================== 智能通道推荐（F4 扩展） ==================== */

  // 订单智能方案保存的通道组合（全链路总成本升序，order-new 页生成；
  // loadData 装载订单后刷新 —— 模块级初始化时 order 尚未就绪）
  let smartChannels = [];
  const importedChanIds = {};   // 已生成运力行的组合 id（防重复导入）

  // 组合类型 → 页面通道分组
  const TYPE_TO_KIND = { road: 'road', rail_direct: 'direct', rail_transit: 'transit' };

  // 可复用的空白占位行（全空且未认领组合）：导入时优先填充，避免「空行 + 实价行」堆积
  function takePlaceholder(kind) {
    return KINDS[kind].list.find(r =>
      !r.chanId && !r.carrier && !r.roadCarrier &&
      !Number(r.idleCapacity) && !Number(r.plannedQty) && !Number(r.price)) || null;
  }

  // 按组合生成/填充一条运力行：映射口径统一来自 order-new-data 的共享实现。
  // 所有生成路径统一走比例闸门（货量有效 + Σ占比=100% + 该方式占比>0），
  // 生成后按比例全局重算各行计划运量（含新行），杜绝总货运量占比超 100%。
  // opts.quiet：批量导入时不逐条 toast（由调用方统一汇总）；返回是否生成成功
  function importCombo(chan, opts) {
    opts = opts || {};
    if (!chan || importedChanIds[chan.id]) return true;   // 已生成视为成功（幂等，供批量统计）
    const type = comboType(chan);
    const kind = TYPE_TO_KIND[type];
    if (!kind) return false;
    const rKey = data.toChannelGroup(type);

    const gate = ratioGate();
    if (!gate.ok) { if (!opts.quiet) toast(gate.reason, 'error'); return false; }
    if (!(Number(ratioCfg[rKey]) > 0)) {
      if (!opts.quiet) toast('「' + ratioLabel(rKey) + '」分配占比为 0%，请先在比例配置中调整后再生成', 'error');
      return false;
    }

    const built = ON.buildCapacityRowFromCombo(chan, order); // 与建单预填同一映射
    if (!built) return false;
    const holder = takePlaceholder(kind);
    let row;
    if (holder) {
      // 复用占位行：保留原行 id——运输方案批次按 capacityId 关联运力行（时效 / 单价联动来源），行 id 稳定才能避免批次引用失效
      Object.assign(holder, built, { id: holder.id });
      row = holder;
    } else {
      KINDS[kind].list.push(built);
      row = built;
    }

    const priced = chan.totalCost != null;
    importedChanIds[chan.id] = true;
    applyRatioAllocation();       // 按比例重算全部运力行（含新行）并刷新列表与指标
    renderSmartSection();
    scheduleAutoSave();
    if (!opts.quiet) {
      toast(priced
        ? '已按「' + chan.label + '」生成运力行，价格 ' + row.price + ' 元/吨 随组合自动带入；已按比例重算（' + ratioSummaryText() + '）'
        : '已带入「' + chan.label + '」路径：该组合费率缺失，运价需人工补充', priced ? '' : 'error');
    }
    return true;
  }

  const SMART_SRC_TEXT = {
    computed: { cls: 'smart-src-computed', text: '精确计价' },
    port_channel: { cls: 'smart-src-port', text: '港口通道综合报价' },
    none: { cls: 'smart-src-missing', text: '费率缺失' },
  };

  /**
   * 依赖校准：以订单当前核心信息 + 实时模块价格重算可行通道组合。
   * 修正「下游依赖建单早期快照」的倒置问题——订单被编辑或价格指数更新后，
   * 运力方案始终基于最新数据；优化器不可用或失败时回退到订单快照。
   */
  async function refreshSmartChannels() {
    if (!order || !window.HZChannelOptimizer) return;
    try {
      const datasets = await Promise.all([
        HZDB.get('ports'), HZDB.get('rails'), HZDB.get('stations'),
        HZDB.get('warehouses'), HZDB.get('fleets'),
        HZDB.get('truckPrices'), HZDB.get('railPrices'),
      ]);
      const out = window.HZChannelOptimizer.build({
        port: order.destPort || '',
        destination: order.destination || {},
        tonnage: Number(order.cargoTotal) || 0,
        goods: order.cargoName || '',
        category: order.category || '',
      }, {
        ports: datasets[0], rails: datasets[1], stations: datasets[2],
        warehouses: datasets[3], fleets: datasets[4],
        truckPrices: datasets[5], railPrices: datasets[6],
        transferStations: (data && data.TRANSFER_OPTIONS) || [],
      });
      if (out.combos.length) {
        smartChannels = out.combos;
        renderSmartSection();
      }
    } catch (e) {
      console.warn('运力方案通道重算失败，沿用订单快照：', e);
    }
  }

  // 组合卡片占比标签：随比例配置实时更新（refreshRatioPanel 定向刷新）
  function ratioTagHtml(chan) {
    const rKey = data.toChannelGroup(comboType(chan));
    return '<span class="smart-tag ratio-tag' + (!(Number(ratioCfg[rKey]) > 0) ? ' ratio-zero' : '') +
      '" data-ratio-tag="' + rKey + '">' + ratioTagText(rKey) + '</span>';
  }

  // 智能通道推荐面板（无组合数据时整节隐藏，不影响原手工流程）
  function renderSmartSection() {
    const box = els.smartSection;
    if (!box) return;
    if (!smartChannels.length) {
      box.hidden = true;
      box.innerHTML = '';
      return;
    }
    const importedCount = smartChannels.filter(c => importedChanIds[c.id]).length;
    const head = '<div class="panel-head">' +
      '<span class="panel-title">智能通道推荐</span>' +
      '<span class="panel-sub">按订单信息 + 各模块实时价格拼装 · 全链路总成本升序 · 一键生成运力行</span>' +
      '</div>' +
      '<div class="smart-list">' +
      smartChannels.map(chan => {
        const tag = SMART_SRC_TEXT[chan.effSource] || SMART_SRC_TEXT.none;
        const done = !!importedChanIds[chan.id];
        const selected = order.smartPlan && Array.isArray(order.smartPlan.selectedChannelIds)
          && order.smartPlan.selectedChannelIds.indexOf(chan.id) >= 0;
        // 运量派生 / 基准（与订单智能方案卡同口径，来自通道模型底座）
        const q = chan.qty || {};
        let qtyText = '';
        if (q.qty) {
          qtyText = '需 ' + q.qty + ' ' + q.unit + (q.road ? ' + 短驳 ' + q.road.qty + ' ' + q.road.unit : '');
        }
        return '<div class="smart-card' + (done ? ' done' : '') + (selected ? ' picked' : '') + '">' +
          '<div class="smart-line1">' +
          '<span class="smart-rank' + (chan.rank === 1 && chan.effSource === 'computed' ? ' top' : '') + '">#' + chan.rank + '</span>' +
          '<span class="smart-mode">' + data.esc(chan.label) + '</span>' +
          '<span class="smart-cost">' + (chan.totalCost != null
            ? data.esc(chan.totalCost) + '<span class="smart-unit">元/吨</span>'
            : '—<span class="smart-unit">待补全</span>') + '</span>' +
          (selected ? '<span class="smart-pick-tag">订单已选</span>' : '') +
          '</div>' +
          '<div class="smart-path">' + data.esc(chan.path) + '</div>' +
          '<div class="smart-foot">' +
          (qtyText ? '<span class="smart-tag">' + data.esc(qtyText) + '</span>' : '') +
          ratioTagHtml(chan) +
          (chan.basis ? '<span class="smart-tag">' + data.esc(chan.basis) + '</span>' : '') +
          '<span class="smart-tag ' + tag.cls + '">' + tag.text + '</span>' +
          (chan.missingLegs && chan.missingLegs.length
            ? '<span class="smart-missing">缺失：' + data.esc(chan.missingLegs.join('；')) + '</span>' : '') +
          '<button type="button" class="btn-primary btn-sm smart-import" data-chan="' + data.esc(chan.id) + '"' +
          (done ? ' disabled' : '') + '>' + (done ? '已生成运力行' : '生成运力行') + '</button>' +
          '</div></div>';
      }).join('') +
      '</div>' +
      (importedCount < smartChannels.length
        ? '<div class="smart-actions"><button type="button" class="btn-ghost btn-sm" id="smart-import-all">按成本升序依次全部带入</button></div>'
        : '');
    box.innerHTML = head;
    box.hidden = false;

    box.querySelectorAll('.smart-import').forEach(btn => {
      btn.addEventListener('click', () => {
        const chan = smartChannels.find(c => c.id === btn.getAttribute('data-chan'));
        importCombo(chan);
      });
    });
    const allBtn = box.querySelector('#smart-import-all');
    if (allBtn) {
      allBtn.addEventListener('click', () => {
        // 比例闸门：Σ占比须恰好 100%（统一口径，未满足禁止生成）
        const gate = ratioGate();
        if (!gate.ok) { toast(gate.reason, 'error'); return; }
        // 已按总成本升序，依次导入；占比 0% 的方式跳过（0% 生成的 0 吨运力无意义）
        let done = 0;
        const skipped = [];
        smartChannels.forEach(chan => {
          if (importedChanIds[chan.id]) return;
          const rKey = data.toChannelGroup(comboType(chan));
          if (!(Number(ratioCfg[rKey]) > 0)) { skipped.push(chan.label); return; }
          if (importCombo(chan, { quiet: true })) done++;
        });
        renderSmartSection();
        if (done) {
          toast('已按比例依次生成 ' + done + ' 条运力行（' + ratioSummaryText() + '）' +
            (skipped.length ? '；已跳过占比 0% 的方式：' + skipped.join('、') : ''));
        } else if (skipped.length) {
          toast('未生成任何运力行：下列方式占比为 0%，请先在比例配置中调整 —— ' + skipped.join('、'), 'error');
        }
      });
    }
  }

  /* ==================== 保存 / 完成 / 报告 ==================== */

  // 保存全部通道运力：整体替换该订单运力记录（含 id/chanId，供运输方案批次关联与重复导入认领）
  // F5 空白行过滤：与 takePlaceholder 口径一致并补起终点——全空行不落库，避免幽灵行混入④批次通道选项
  async function saveAll() {
    const list = allRows().map(r => {
      const item = {
        id: r.id, orderId: id, channelType: r.channelType,
        origin: r.origin || '', destination: r.destination || '',
        idleCapacity: Number(r.idleCapacity) || 0,
        plannedQty: Number(r.plannedQty) || 0,
        price: Number(r.price) || 0,
        leadTime: Number(r.leadTime) || 0,
        carrier: r.carrier || '',
      };
      if (r.chanId) item.chanId = r.chanId; // 组合归属：重进页面不重复导入
      if (r.transfer) item.transfer = r.transfer;
      if (r.roadCarrier) item.roadCarrier = r.roadCarrier;
      return item;
    }).filter(item =>
      // 仅按实质业务字段判定（起终点为订单默认值恒非空，不计入——否则占位幽灵行永远过滤不掉，混入④批次通道选项）
      !!(item.chanId || item.carrier || item.roadCarrier ||
         item.idleCapacity || item.plannedQty || item.price)
    );
    const ok = await data.upsertCapacities(id, list);
    if (ok) await ackStale('capacity');
    return ok;
  }

  // F8：运力数据已重新落库，视为对上游回改的核对确认（更新 staleAck 后守卫条过期提示消除）
  async function ackStale(stage) {
    order.staleAck = Object.assign({}, order.staleAck, { [stage]: new Date().toISOString() });
    return data.patchOrder(id, { staleAck: order.staleAck });
  }

  // 完成方案：保存 + 分配闸门校验（F4：足额分配且存在有效单价）+ 状态推进至「方案编制中」+ 展示完成浮层
  // （F1：经 transitionStatus 流转并写操作日志；闸门不通过阻断推进，不弹浮层）
  // （写库失败 HZDB 已 toast：不弹完成浮层，内存现场保留供重试）
  async function completePlan() {
    if (!await saveAll()) return;
    const v = data.validateCapacityAllocation(allRows(), order.cargoTotal);
    if (!v.ok) { toast(v.reason, 'error'); return; }
    if (!await data.transitionStatus(id, 'plan', '当前操作员', 'capacity', '运力方案完成')) return;
    els.doneMask.hidden = false;
  }

  // 报告键值对片段（strong 为 true 时值加粗）
  function kv(label, value, strong) {
    return '<div><b>' + label + '</b>' + (strong ? '<strong>' : '') + data.esc(value || '—') + (strong ? '</strong>' : '') + '</div>';
  }

  // 构建运输组织方案报告：订单 / 港口 / 铁路 / 公路 / 核心指标五节（无港口时章节号前移）
  function buildReport() {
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

    // 港口信息：存在任一关键字段才输出该节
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

    // 章节号：无港口信息时后续章节前移
    els.rptRailH.textContent = (hasPort ? '三' : '二') + '、铁路运力信息';
    els.rptRoadH.textContent = (hasPort ? '四' : '三') + '、公路运力信息';
    els.rptMetricH.textContent = (hasPort ? '五' : '四') + '、核心指标';

    // 铁路表：铁路直达 + 公铁联运
    const railRows = KINDS.direct.list.concat(KINDS.transit.list);
    els.rptRailRows.innerHTML = railRows.length
      ? railRows.map(r =>
          '<tr>' +
            '<td>' + data.esc(data.channelLabel(r)) + '</td>' +
            '<td>' + data.esc(r.origin || '—') + '</td>' +
            '<td>' + data.esc(r.transfer || '—') + '</td>' +
            '<td>' + data.esc(r.destination || '—') + '</td>' +
            '<td>' + data.fmtNum(r.idleCapacity) + '</td>' +
            '<td>' + data.fmtNum(r.plannedQty) + '</td>' +
            '<td>' + (r.price > 0 ? data.fmtNum(r.price) : '—') + '</td>' +
            '<td>' + (r.leadTime > 0 ? data.fmtNum(r.leadTime) : '—') + '</td>' +
            '<td>' + data.esc(r.carrier || '—') + '</td>' +
          '</tr>'
        ).join('')
      : '<tr><td colspan="9" style="text-align:center">暂无铁路运力</td></tr>';

    els.rptRoadRows.innerHTML = KINDS.road.list.length
      ? KINDS.road.list.map(r =>
          '<tr>' +
            '<td>公路直达</td>' +
            '<td>' + data.esc(r.origin || '—') + '</td>' +
            '<td>' + data.esc(r.destination || '—') + '</td>' +
            '<td>' + data.fmtNum(r.idleCapacity) + '</td>' +
            '<td>' + data.fmtNum(r.plannedQty) + '</td>' +
            '<td>' + (r.price > 0 ? data.fmtNum(r.price) : '—') + '</td>' +
            '<td>' + (r.leadTime > 0 ? data.fmtNum(r.leadTime) : '—') + '</td>' +
            '<td>' + data.esc(r.carrier || '—') + '</td>' +
          '</tr>'
        ).join('')
      : '<tr><td colspan="8" style="text-align:center">暂无公路运力</td></tr>';

    const m = computeMetrics();
    els.rptMetrics.innerHTML =
      '<div class="rpt-metric">' +
        '<div class="m-label">总运费</div>' +
        '<div class="m-value">' + (m.totalFreight > 0 ? data.fmtMoney(m.totalFreight) : '—') + '</div>' +
        '<div style="font-size:12px;color:#86909C;margin-top:2px">总闲置运力 ' + data.fmtNum(m.railIdle + m.roadIdle) + ' 吨/天</div>' +
      '</div>' +
      '<div class="rpt-metric">' +
        '<div class="m-label">运输时间</div>' +
        '<div class="m-value">' + m.maxLead + ' 天</div>' +
        '<div style="font-size:12px;color:#86909C;margin-top:2px">关键路径（最长时效）</div>' +
      '</div>';
  }

  // 下载 PDF：构建报告 + 触发打印（基于内存模型，不额外写入存储）
  function downloadPdf() {
    buildReport();
    window.print();
  }

  /* ==================== 事件绑定与初始化 ==================== */

  // 绑定事件、填充摘要并完成首次渲染（boot 中 loadData 之后调用）
  function initPage() {
    // 数字字段输入：直接更新模型（不重渲染，避免输入中断）
    document.addEventListener('input', e => {
      const input = e.target;
      if (!input.matches || !input.matches('input[type="number"][data-f]')) return;
      const rowEl = input.closest('[data-row]');
      if (!rowEl) return;
      setRow(rowEl.dataset.row, input.dataset.f, input.value);
    });

    // 全局点击委托：最前统一收起打开的搜索下拉面板（面板外点击）
    document.addEventListener('click', e => {
      document.querySelectorAll('.ss-panel.open').forEach(panel => {
        if (!panel.parentElement.contains(e.target)) panel.classList.remove('open');
      });

      // 删除路线
      const del = e.target.closest('[data-del]');
      if (del) {
        const rowEl = del.closest('[data-row]');
        const found = rowById(rowEl.dataset.row);
        if (found) removeRow(found.kind, found.row.id);
        return;
      }

      // 添加路线
      const add = e.target.closest('[data-add]');
      if (add) {
        addRow(add.dataset.add);
        return;
      }

      // 折叠面板开合
      const collapse = e.target.closest('[data-collapse]');
      if (collapse) {
        collapse.closest('.flow-collapse').classList.toggle('open');
        return;
      }

      // 完成方案
      if (e.target.closest('.js-complete')) {
        completePlan();
        return;
      }

      // 下载 PDF
      if (e.target.closest('.js-pdf')) {
        downloadPdf();
        return;
      }

      // 完成浮层：继续修改
      if (e.target.closest('.js-keep')) {
        els.doneMask.hidden = true;
        return;
      }

      // 完成浮层：点击遮罩关闭
      if (e.target === els.doneMask) {
        els.doneMask.hidden = true;
      }
    });

    // 头部与浮层摘要：订单号 + 货物名称 · 总量
    els.headMono.textContent = order.id;
    els.doneMono.textContent = order.id;
    els.headCargo.textContent = (order.cargoName ? order.cargoName + ' · ' : '') + data.fmtNum(order.cargoTotal) + ' 吨';

    // 步骤条与底部导航链接
    els.btnPrev.href = 'order-port.html?id=' + encodeURIComponent(id);
    els.stepBackPort.href = 'order-port.html?id=' + encodeURIComponent(id);
    els.stepBackForm.href = 'order-new.html?id=' + encodeURIComponent(id);
    els.btnDetail.href = 'order-detail.html?id=' + encodeURIComponent(id);
    // 完成浮层入口：订单详情 / 第四环节运输方案（href 需带订单 id）
    els.btnGotoDetail.href = 'order-detail.html?id=' + encodeURIComponent(id);
    els.btnGotoPlan.href = 'order-plan.html?id=' + encodeURIComponent(id);

    // 渲染三通道列表 + 指标
    renderList('direct');
    renderList('transit');
    renderList('road');
    refreshMetrics();
    renderRatioSection();
    renderSmartSection();
    // F4 按钮准入：「完成方案」仅在待运力（capacity）状态可推；
    // 方案编制中（plan）及后续状态由④运输方案页确认推进，③保存数据即可
    document.querySelectorAll('.js-complete').forEach(el => { el.hidden = order.status !== 'capacity'; });
    // 依赖校准：以订单当前字段 + 实时模块价格重算通道组合（不依赖建单时的过期快照）
    refreshSmartChannels();

    // 按订单存在性展示内容区
    els.missing.hidden = true;
    els.steps.hidden = false;
    els.head.hidden = false;
    els.metrics.hidden = false;
    els.railSection.hidden = false;
    els.roadSection.hidden = false;
    els.footer.hidden = false;
  }

  // F3 环节准入软守卫 + F8 上游回改失效提示（软提示，不阻断操作）
  function showGuard() {
    let html = '';
    // F8：上游回改（吨数/港口/目的地）晚于本环节核对确认时间 → 提示核对
    const stale = order.staleDownstream;
    const ackAt = order.staleAck && order.staleAck.capacity;
    if (stale && stale.at && (!ackAt || new Date(stale.at) > new Date(ackAt))) {
      const fields = Array.isArray(stale.fields) && stale.fields.length ? stale.fields.join('、') : '关键字段';
      html += '<div class="guard-row"><span>上游订单信息已修改（' + data.esc(fields) + '），本环节运力数据可能过期，请核对后重新保存。</span></div>';
    }
    if (order.status !== 'capacity') {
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
    initPage();
  }
  boot().catch(err => console.error('运力方案页初始化失败：', err));
})();
