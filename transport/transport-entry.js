// ===== transport-entry 模块脚本（运输信息录入）=====
// 依赖 trips-store.js 提供的共享数据层；数据持久化到 PostgreSQL，
// 保存成功后调度看板（每 5 秒拉取 /api/trips）自动同步
(function () {
  'use strict';

  // 本页对应的导航路径（与 navbar.html 中 data-path 一致）
  const NAV_PATH = '运输调度管理 / 信息录入';

  // 设置导航栏选中态：子项高亮 + 展开父级菜单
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

  /* ==================== 信息录入 ==================== */

  const store = window.TripsStore;
  const MODES = store.MODES;
  const esc = store.esc;

  let state = { seq: 0, trips: [] };  // boot 时经 HZDB 缓存基座从数据库装载

  const $ = id => document.getElementById(id);
  const els = {
    tabs: $('entry-tabs'),
    planForm: $('plan-form'),
    plOrder: $('pl-order'),
    progressForm: $('progress-form'),
    newForm: $('new-form'),
    pOrder: $('p-order'),
    pTrip: $('p-trip'),
    pPreview: $('p-preview'),
    pNode: $('p-node'),
    pTime: $('p-time'),
    pLoaded: $('p-loaded'),
    pActual: $('p-actual'),
    pNote: $('p-note'),
    nId: $('n-id'),
    nMode: $('n-mode'),
    nFrom: $('n-from'),
    nTo: $('n-to'),
    nCargo: $('n-cargo'),
    nTons: $('n-tons'),
    nOrder: $('n-order'),
    orderList: $('order-list'),
    nNode: $('n-node'),
    nNodeField: $('n-node-field'),
    nNodesField: $('n-nodes-field'),
    nNodes: $('n-nodes'),
    nAddNode: $('n-add-node'),
    logList: $('log-list'),
    toast: $('toast'),
  };

  // ===== 工具 =====
  const pad = n => String(n).padStart(2, '0');

  // datetime-local 输入框默认值（当前时间）
  function nowLocal() {
    const d = new Date();
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }

  // 记录时间显示：MM-DD HH:mm
  function fmtLog(ts) {
    const d = new Date(ts);
    return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }

  let toastTimer = null;
  function toast(msg, type) {
    els.toast.textContent = msg;
    els.toast.classList.toggle('error', type === 'error');
    els.toast.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => els.toast.classList.remove('show'), 2200);
  }

  // ===== 页签切换 =====
  els.tabs.addEventListener('click', e => {
    const btn = e.target.closest('.tab');
    if (!btn) return;
    els.tabs.querySelectorAll('.tab').forEach(b => b.classList.toggle('active', b === btn));
    const isProgress = btn.dataset.tab === 'progress';
    els.planForm.hidden = btn.dataset.tab !== 'plan';
    els.progressForm.hidden = !isProgress;
    els.newForm.hidden = btn.dataset.tab !== 'new';
    if (isProgress) refreshTripSelect();
    if (btn.dataset.tab === 'plan') onPlanOrderChange();
  });

  // ===== 运输计划：按订单录入吨位计划 =====
  // 选订单后自动按车次预填（出港＝已到「发出」节点；在途＝已发出未到库；入库＝已到库车次，
  // 录有实际到货重量按实际值），可修改后保存；保存值持久化在字典 trip_plan（按订单号一条）
  const PLAN_FIELDS = [
    ['pl-total', 'total'], ['pl-road', 'road'], ['pl-rail', 'rail'],
    ['pl-road-out', 'roadOut'], ['pl-rail-out', 'railOut'],
    ['pl-road-transit', 'roadTransit'], ['pl-rail-transit', 'railTransit'],
    ['pl-road-stocked', 'roadStocked'], ['pl-rail-stocked', 'railStocked'],
  ];
  const PLAN_SCOPE = 'trip_plan';
  const PLAN_ALL_KEY = '__ALL__';   // 「全部车次（不限订单）」的保存键

  function planTrips() {
    const order = els.plOrder.value.trim();
    return order ? state.trips.filter(t => (t.orderId || '').trim() === order) : state.trips;
  }

  // 按车次实时计算计划值（预填默认值，与调度看板同口径）
  function computePlan() {
    const trips = planTrips();
    const sum = list => list.reduce((s, t) => s + (Number(t.tons) || 0), 0);
    const isRail = t => t.mode === 'rail' || t.mode === 'inter';
    const railTrips = trips.filter(isRail);
    const roadTrips = trips.filter(t => t.mode === 'road');
    const departed = t => store.isDeparted(t);
    const done = t => store.isDone(t);
    const tonsOf = t => t.actualTons != null ? Number(t.actualTons) : (Number(t.tons) || 0);
    const transitTrips = trips.filter(t => departed(t) && !done(t));
    const doneTrips = trips.filter(done);
    return {
      total: sum(trips),
      road: sum(roadTrips),
      rail: sum(railTrips),
      roadOut: sum(roadTrips.filter(departed)),
      railOut: sum(railTrips.filter(departed)),
      roadTransit: sum(transitTrips.filter(t => t.mode === 'road')),
      railTransit: sum(transitTrips.filter(isRail)),
      roadStocked: sum(doneTrips.filter(t => t.mode === 'road').map(tonsOf)),
      railStocked: sum(doneTrips.filter(isRail).map(tonsOf)),
    };
  }

  // 已保存计划（HZDB 字典 trip_plan：[{code, label, payload}]）；未保存返回 null
  function savedPlan(key) {
    const entries = (window.HZDB && HZDB.dicts()[PLAN_SCOPE]) || [];
    const hit = entries.find(e => e.code === key);
    return (hit && hit.payload) || null;
  }

  function fillPlanInputs(p) {
    PLAN_FIELDS.forEach(([id, k]) => { $(id).value = p[k] == null ? '' : String(p[k]); });
  }

  // 选订单（或切到本页签）→ 有保存值回填保存值，否则按车次实时预填
  function onPlanOrderChange() {
    const key = els.plOrder.value.trim() || PLAN_ALL_KEY;
    fillPlanInputs(savedPlan(key) || computePlan());
  }

  els.plOrder.addEventListener('change', onPlanOrderChange);

  els.planForm.addEventListener('submit', async e => {
    e.preventDefault();
    const key = els.plOrder.value.trim() || PLAN_ALL_KEY;
    const payload = {};
    for (const [id, k] of PLAN_FIELDS) {
      const raw = $(id).value.trim();
      if (raw === '') {
        toast('请填写完整的运输计划数值', 'error');
        return;
      }
      const n = Number(raw);
      if (isNaN(n) || n < 0) {
        toast('运输计划数值格式不正确', 'error');
        return;
      }
      payload[k] = n;
    }
    // 汽运运输计划 + 火运运输计划 必须等于总吨数
    if (Math.abs(payload.road + payload.rail - payload.total) > 0.001) {
      toast('汽运运输计划 + 火运运输计划 必须等于总吨数', 'error');
      return;
    }
    const entries = (window.HZDB && HZDB.dicts()[PLAN_SCOPE] || []).slice();
    const entry = { code: key, label: key === PLAN_ALL_KEY ? '全部车次' : key, payload };
    const idx = entries.findIndex(x => x.code === key);
    if (idx >= 0) entries[idx] = entry; else entries.push(entry);
    if (await HZDB.putDict(PLAN_SCOPE, entries)) {
      toast(key === PLAN_ALL_KEY ? '运输计划已保存（全部车次）' : `订单 ${key} 运输计划已保存`);
    }
  });

  // ===== 进度上报 =====
  // 车次下拉：仅列出进行中的车次（选定订单后只显示该订单名下车次）
  function refreshTripSelect() {
    const order = els.pOrder ? els.pOrder.value.trim() : '';
    const all = state.trips.filter(t => !store.isDone(t));
    const running = order ? all.filter(t => (t.orderId || '').trim() === order) : all;
    els.pTrip.innerHTML = running.length
      ? running.map(t => {
          return `<option value="${esc(t.id)}">${esc(t.id)} · ${store.modeName(t)} · ${esc(t.from)}→${esc(t.to)} · 当前：${store.getNodes(t)[t.nodeIndex]}</option>`;
        }).join('')
      : `<option value="">${order ? '该订单暂无进行中车次' : '暂无进行中车次，请先新增车次'}</option>`;
    onTripChange();
  }

  // 订单筛选下拉：选项来自业务订单台账（与新增车次关联订单同源），运输计划/进度上报共用
  function fillOrderSelect() {
    const opts = store.ledgerOrderOptions();
    const html = '<option value="">全部车次（不限订单）</option>' +
      opts.map(o => `<option value="${esc(o.code)}">${esc(o.code)} · ${esc(o.cargo || '未填货名')}</option>`).join('');
    [els.pOrder, els.plOrder].forEach(sel => {
      if (!sel) return;
      const cur = sel.value;
      sel.innerHTML = html;
      if ([...sel.options].some(o => o.value === cur)) sel.value = cur;
    });
  }

  if (els.pOrder) els.pOrder.addEventListener('change', refreshTripSelect);

  // 选中车次后：渲染进度预览 + 生成可上报节点选项（当前节点及之后）
  function onTripChange() {
    const trip = state.trips.find(t => t.id === els.pTrip.value);
    if (!trip) {
      els.pPreview.innerHTML = '<div class="preview-empty">请选择车次</div>';
      els.pNode.innerHTML = '';
      return;
    }
    const nodes = store.getNodes(trip);
    els.pPreview.innerHTML = store.stepperHTML(trip);
    els.pNode.innerHTML = nodes.map((n, i) =>
      i >= trip.nodeIndex
        ? `<option value="${i}"${i === Math.min(trip.nodeIndex + 1, nodes.length - 1) ? ' selected' : ''}>${esc(n)}</option>`
        : ''
    ).join('');
  }

  els.pTrip.addEventListener('change', onTripChange);

  // 提交上报：更新车次节点与时间（可录实际到货重量），写入日志
  els.progressForm.addEventListener('submit', async e => {
    e.preventDefault();
    const trip = state.trips.find(t => t.id === els.pTrip.value);
    if (!trip) {
      toast('请先选择车次', 'error');
      return;
    }
    const nodes = store.getNodes(trip);
    const nodeIndex = Number(els.pNode.value);
    const nodeTime = new Date(els.pTime.value).getTime();

    // 已拉吨数（选填）：运输中已拉重量
    const loadedRaw = els.pLoaded.value.trim();
    let loadedValue = null;
    if (loadedRaw !== '') {
      loadedValue = Number(loadedRaw);
      if (isNaN(loadedValue) || loadedValue < 0) {
        toast('已拉吨数格式不正确', 'error');
        return;
      }
    }

    // 实际到货重量（选填）：填写时校验并更新车次
    const actualRaw = els.pActual.value.trim();
    let actualValue = null;
    if (actualRaw !== '') {
      actualValue = Number(actualRaw);
      if (isNaN(actualValue) || actualValue < 0) {
        toast('实际到货重量格式不正确', 'error');
        return;
      }
    }

    const prev = { nodeIndex: trip.nodeIndex, time: trip.time,
                   loadedTons: trip.loadedTons, actualTons: trip.actualTons };
    trip.nodeIndex = nodeIndex;
    trip.time = nodeTime;
    if (loadedValue != null) trip.loadedTons = loadedValue;
    if (actualValue != null) trip.actualTons = actualValue;
    if (!await store.save(state)) {
      Object.assign(trip, prev);  // 落库失败回滚，内存保留原状可重试
      return;
    }

    // 日志附带到货重量与亏吨率（如已录入）
    const rate = store.lossRate(trip);
    const rateText = rate == null ? ''
      : rate < 0 ? ` · 溢吨 ${Math.abs(rate).toFixed(2)}%` : ` · 亏吨率 ${rate.toFixed(2)}%`;
    const note = els.pNote.value.trim();
    store.pushLog({
      time: Date.now(),
      tripId: trip.id,
      action: `进度上报：${nodes[nodeIndex]}${loadedValue != null ? ` · 已拉 ${loadedValue}吨` : ''}${actualValue != null ? ` · 到货 ${actualValue}吨` : ''}${rateText}`,
      note: note || '',
    });

    els.pNote.value = '';
    els.pTime.value = nowLocal();
    // 已录过则回显，便于核对
    els.pLoaded.value = trip.loadedTons == null ? '' : trip.loadedTons;
    els.pActual.value = trip.actualTons == null ? '' : trip.actualTons;
    linkToast(`车次 ${trip.id} 已更新至「${nodes[nodeIndex]}」`);
    refreshTripSelect();
    renderLogs();
  });

  // ===== 新增车次 =====
  // 车次号自动编号：前缀(按运输方式 ZD/LY/QY/ZY) + 日期(YYMMDD) + 当日同前缀序号(001 递增)
  const TRIP_ID_PREFIX = { rail: 'ZD', inter: 'LY', road: 'QY', custom: 'ZY' };

  function prefillId() {
    const d = new Date();
    const pad = n => String(n).padStart(2, '0');
    const prefix = (TRIP_ID_PREFIX[els.nMode.value] || 'YS') +
      String(d.getFullYear()).slice(2) + pad(d.getMonth() + 1) + pad(d.getDate()) + '-';
    let seq = 1;
    state.trips.forEach(t => {
      const id = (t.id || '').trim();
      if (!id.startsWith(prefix)) return;
      const m = id.slice(prefix.length).match(/^(\d+)/);
      if (m) seq = Math.max(seq, Number(m[1]) + 1);
    });
    els.nId.value = prefix + String(seq).padStart(3, '0');
  }

  // ===== 自定义节点链编辑器 =====
  // 添加一行节点输入框（可选填默认值）
  function addNodeRow(value) {
    const row = document.createElement('div');
    row.className = 'node-row';
    row.innerHTML = '<span class="node-idx"></span><input class="input" placeholder="如：请车" /><button type="button" class="node-del" title="删除节点">×</button>';
    if (value) row.querySelector('input').value = value;
    els.nNodes.appendChild(row);
    refreshNodeRows();
  }

  // 刷新行编号；少于 2 行时禁用删除
  function refreshNodeRows() {
    const rows = els.nNodes.querySelectorAll('.node-row');
    rows.forEach((r, i) => {
      r.querySelector('.node-idx').textContent = i + 1;
      r.querySelector('.node-del').disabled = rows.length <= 2;
    });
  }

  // 读取编辑器中的节点链（过滤空行）
  function collectNodes() {
    return [...els.nNodes.querySelectorAll('input')]
      .map(i => i.value.trim())
      .filter(Boolean);
  }

  els.nAddNode.addEventListener('click', () => addNodeRow());

  els.nNodes.addEventListener('click', e => {
    const del = e.target.closest('.node-del');
    if (!del) return;
    if (els.nNodes.querySelectorAll('.node-row').length <= 2) {
      toast('自定义节点至少需要 2 个', 'error');
      return;
    }
    del.closest('.node-row').remove();
    refreshNodeRows();
  });

  // 运输方式切换：预设模式显示"当前节点"下拉，自定义模式显示节点链编辑器
  function fillNewNodes() {
    const nodes = MODES[els.nMode.value].nodes;
    els.nNode.innerHTML = nodes.map((n, i) =>
      `<option value="${i}"${i === 0 ? ' selected' : ''}>${n}</option>`
    ).join('');
  }

  function onModeChange() {
    const isCustom = els.nMode.value === 'custom';
    els.nNodeField.hidden = isCustom;
    els.nNodesField.hidden = !isCustom;
    if (isCustom) {
      if (!els.nNodes.children.length) {
        addNodeRow();
        addNodeRow();
      }
      refreshNodeRows();
    } else {
      fillNewNodes();
    }
    prefillId(); // 编码格式随运输方式联动（ZD/LY/QY/ZY + 日期 + 序号）
  }

  els.nMode.addEventListener('change', onModeChange);

  els.newForm.addEventListener('submit', async e => {
    e.preventDefault();
    const id = els.nId.value.trim();
    if (!id) {
      toast('请填写车次号', 'error');
      return;
    }
    if (state.trips.some(t => t.id === id)) {
      toast(`车次号 ${id} 已存在`, 'error');
      return;
    }

    const isCustom = els.nMode.value === 'custom';
    let trip;
    if (isCustom) {
      // 自定义通道：校验并组装节点链
      const nodes = collectNodes();
      if (nodes.length < 2) {
        toast('自定义节点至少需要 2 个（请填写节点名称）', 'error');
        return;
      }
      if (new Set(nodes).size !== nodes.length) {
        toast('自定义节点名称不能重复', 'error');
        return;
      }
      trip = { mode: 'custom', nodes, nodeIndex: 0 };
    } else {
      trip = { mode: els.nMode.value, nodeIndex: Number(els.nNode.value) };
    }

    Object.assign(trip, {
      id,
      from: els.nFrom.value.trim(),
      to: els.nTo.value.trim(),
      cargo: els.nCargo.value.trim(),
      tons: Number(els.nTons.value),
      orderId: els.nOrder.value.trim(),
      time: Date.now(),
    });

    // 关联订单校验（跨系统一致性）：必须引用业务台账中的有效订单（已终止订单不参与关联）
    if (trip.orderId) {
      const hit = findLedgerOrder(trip.orderId);
      if (!hit) {
        toast(`关联订单 ${trip.orderId} 不在业务订单台账中，请从建议列表选择`, 'error');
        return;
      }
      // 超量预警（不阻断）：车次吨位超出订单剩余待运量时人工核实
      if (hit.remaining > 0 && trip.tons > hit.remaining) {
        toast(`提示：吨位超出订单 ${hit.code} 剩余待运量 ${fmtQty(hit.remaining)} 吨，请核实`);
      }
    }

    state.trips.push(trip);
    if (!await store.save(state)) {
      state.trips.pop();  // 落库失败回滚，车次号已被消耗（seq 已持久化）
      return;
    }

    store.pushLog({
      time: Date.now(),
      tripId: trip.id,
      action: `新增车次：${store.modeName(trip)} · ${trip.from}→${trip.to} · ${trip.cargo} ${trip.tons}吨${trip.orderId ? ` · 订单 ${trip.orderId}` : ' · 未关联订单'}`,
      note: '',
    });

    els.newForm.reset();
    onModeChange();
    prefillId();
    fillOrderList();
    linkToast(`车次 ${trip.id} 创建成功`);
    renderLogs();
  });

  // 关联订单建议列表：直读业务订单台账（业务 → 运输联动，消除两系统订单号孤岛）
  // 选项文案展示 货名 / 订单货量 / 剩余待运量 / 订单状态（剩余 = 货量 − 已关联车次吨位合计）
  function fillOrderList() {
    const opts = store.ledgerOrderOptions();
    els.orderList.innerHTML = opts.map(o =>
      `<option value="${esc(o.code)}">${esc(o.cargo || '未填货名')} · 共 ${fmtQty(o.qty)} 吨 · 剩余 ${fmtQty(Math.max(o.remaining, 0))} 吨 · ${esc(o.status)}</option>`
    ).join('');
    fillOrderSelect();
  }

  // 台账订单查找（按 HZ 单号）；未找到返回 null
  function findLedgerOrder(code) {
    return store.ledgerOrderOptions().find(o => o.code === code) || null;
  }

  // 千分位数量显示
  function fmtQty(n) {
    return Number(n || 0).toLocaleString('zh-CN');
  }

  // 联动结果提示：把台账状态推进信息附加到保存成功提示后
  function linkToast(baseMsg) {
    const sync = store.getLastSync();
    if (sync.advanced.length) {
      const detail = sync.advanced.map(a => `${a.code} → ${a.to}`).join('、');
      toast(`${baseMsg}，订单联动：${detail}`);
    } else {
      toast(baseMsg);
    }
  }

  // 选中台账订单后自动带出货名与吨数（公共字段直接映射：ledger.cargo_name → trip.cargo，
  // 吨数默认取订单剩余待运量 = 货量 − 已关联车次吨位合计，可手工修改）
  els.nOrder.addEventListener('change', () => {
    const hit = findLedgerOrder(els.nOrder.value.trim());
    if (hit && hit.cargo) els.nCargo.value = hit.cargo;
    if (hit && Number(hit.remaining) > 0) els.nTons.value = String(Number(hit.remaining));
  });

  // ===== 最近录入记录 =====
  function renderLogs() {
    const logs = store.getLogs().slice(0, 10);
    els.logList.innerHTML = logs.length
      ? logs.map(l => `
          <div class="log-item">
            <div class="log-head"><span>${esc(l.tripId)}</span><span>${fmtLog(l.time)}</span></div>
            <div class="log-main">${esc(l.action)}</div>
            ${l.note ? `<div class="log-note">备注：${esc(l.note)}</div>` : ''}
          </div>`).join('')
      : '<div class="log-empty">暂无录入记录</div>';
  }

  // ===== 初始化 =====
  // 等 HZDB 缓存基座就绪后从数据库装载车次与日志，再初始化表单
  async function boot() {
    await HZDB.ready();
    state = store.load();

    els.pTime.value = nowLocal();
    onModeChange();
    prefillId();
    fillOrderList();
    onPlanOrderChange(); // 运输计划预填（全部车次口径）
    refreshTripSelect();
    renderLogs();
  }
  boot();
})();
