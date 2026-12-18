// ===== transport 模块脚本（调度看板）=====
// 公共导航栏由 /common/fetch.js 加载；车次数据由 trips-store.js 共享
// （PostgreSQL 持久化），信息录入页（transport-entry.html）提交后本页
// 每 5 秒直接拉取 /api/trips 最新数据自动同步显示
(function () {
  'use strict';

  // 本页对应的导航路径（与 navbar.html 中 data-path 一致）
  // 调度看板与车次实时进度独立页（progress.html）共享本脚本，由页面提前声明；
  // 客户端视角菜单为一级项「物流跟踪」，选中态指向该键
  function navPath() {
    if (isClientRole()) return '物流跟踪';
    return window.HZ_NAV_PATH || '运输调度管理 / 调度看板';
  }

  // 设置导航栏选中态：子项高亮 + 展开父级菜单
  function setActiveNav() {
    const navbar = document.getElementById('navbar');
    if (!navbar) return;

    navbar.querySelectorAll('.active').forEach(el => el.classList.remove('active'));

    const item = navbar.querySelector(`[data-path="${navPath()}"]`);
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

  /* ==================== 调度看板 ==================== */

  const store = window.TripsStore;
  const MODES = store.MODES;
  const MODE_KEYS = store.MODE_KEYS;
  const isDone = store.isDone;
  const esc = store.esc;

  // KPI 卡片图标
  const ICONS = {
    total: '<svg viewBox="0 0 24 24"><path d="M12 3 3 8l9 5 9-5-9-5z"/><path d="m3 12.5 9 5 9-5"/></svg>',
    rail:  '<svg viewBox="0 0 24 24"><rect x="5" y="3" width="14" height="13" rx="2.5"/><path d="M5 9.5h14"/><path d="M9 13h.01M15 13h.01"/><path d="M8.5 16 6.5 20M15.5 16l2 4"/><path d="M7 21h10"/></svg>',
    inter: '<svg viewBox="0 0 24 24"><path d="M3.5 7.5h13l-3.2-3.2M20.5 16.5h-13l3.2 3.2"/></svg>',
    road:  '<svg viewBox="0 0 24 24"><path d="M3 16V8l7-2 5 3h4.5a1.5 1.5 0 0 1 1.5 1.5V16"/><circle cx="7.5" cy="17.5" r="1.8"/><circle cx="17" cy="17.5" r="1.8"/><path d="M9.3 17.5h5.4"/></svg>',
    plan:  '<svg viewBox="0 0 24 24"><path d="M4 7h16M4 12h16M4 17h10"/></svg>',
    arrive:'<svg viewBox="0 0 24 24"><path d="M12 21s-6.5-5.6-6.5-10a6.5 6.5 0 0 1 13 0c0 4.4-6.5 10-6.5 10z"/><circle cx="12" cy="10.5" r="2.2"/></svg>',
  };

  // ===== 工具 =====

  // 共享车次数据（boot 时经 HZDB 缓存基座从数据库装载；定时刷新直拉 /api/trips）
  let state = { seq: 0, trips: [] };

  // 页面状态
  let filterMode = 'all';
  let orderQuery = '';   // 当前查询的订单号（空为不查询）
  let statQuery = '';    // 订单车次统计查询（空为全局视图；输入订单号后 KPI/通道卡仅统计该订单）

  // 亏吨预警阈值（%）：亏吨率超过该值标红
  const LOSS_THRESHOLD = 0.5;

  // 重量显示：保留 1 位小数并去掉尾零
  const fmtTons = v => Number(Number(v).toFixed(1));

  // 亏吨率展示片段：负值为溢吨；超过阈值标红
  function lossPartHTML(t) {
    const rate = store.lossRate(t);
    if (rate == null) return '';
    const text = rate < 0 ? `溢吨 ${Math.abs(rate).toFixed(2)}%` : `亏吨率 ${rate.toFixed(2)}%`;
    const cls = rate > LOSS_THRESHOLD ? 'bad' : 'ok';
    return ` <span class="loss-rate ${cls}">到库 ${fmtTons(t.actualTons)}吨 · ${text}</span>`;
  }

  // ===== 工具 =====
  const pad = n => String(n).padStart(2, '0');
  const hhmm = ts => { const d = new Date(ts); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; };
  const hhmmss = ts => { const d = new Date(ts); return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`; };

  const els = {
    kpi: document.getElementById('kpi-grid'),
    flow: document.getElementById('tv-flow'),
    hero: document.querySelector('.module-hero'),
    osTitle: document.getElementById('os-title'),
    tripTitle: document.getElementById('trip-title'),
    tvStats: document.getElementById('tv-stats'),
    roadBody: document.getElementById('road-chains'),
    roadNote: document.getElementById('road-note'),
    railBody: document.getElementById('rail-chains'),
    railNote: document.getElementById('rail-note'),
    tvSummary: document.getElementById('tv-summary'),
    list: document.getElementById('trip-list'),
    lastUpdate: document.getElementById('last-update'),
    orderInput: document.getElementById('order-input'),
    orderBtn: document.getElementById('order-btn'),
    orderSuggestions: document.getElementById('order-suggestions'),
    orderBar: document.getElementById('order-bar'),
  };

  // 统计视图数据：有订单查询时仅统计该订单名下车次，否则为全部车次
  function visibleTrips() {
    const q = statQuery.trim().toUpperCase();
    if (!q) return state.trips;
    return state.trips.filter(t => (t.orderId || '').toUpperCase() === q);
  }

  // ===== 渲染：KPI 总览（仅调度看板，独立进度页无此区块）=====
  function renderKpi() {
    if (!els.kpi || els.kpi.style.display === 'none') return;   // 客户端视角 KPI 已隐藏
    const trips = visibleTrips();
    const stat = key => {
      const list = trips.filter(t => t.mode === key);
      const running = list.filter(t => !isDone(t)).length;
      return { total: list.length, running, done: list.length - running };
    };
    const rail = stat('rail'), inter = stat('inter'), road = stat('road');
    const totalRunning = trips.filter(t => !isDone(t)).length;

    // 重量统计：委托量为全部车次计划吨之和，到达量为已到货车次到货吨之和
    const planTons = trips.reduce((s, t) => s + (Number(t.tons) || 0), 0);
    const arrived = trips.filter(t => t.actualTons != null);
    const actualTons = arrived.reduce((s, t) => s + (Number(t.actualTons) || 0), 0);

    const cards = [
      { cls: '',       mode: 'all',   icon: ICONS.total,  label: '总车次',   value: trips.length,       unit: '车次', trend: `在途 ${totalRunning} · 完毕 ${trips.length - totalRunning}` },
      { cls: 'blue',   mode: 'rail',  icon: ICONS.rail,   label: '铁路直达', value: rail.total,         unit: '车次', trend: `在途 ${rail.running} · 完毕 ${rail.done}` },
      { cls: 'purple', mode: 'inter', icon: ICONS.inter,  label: '公铁联运', value: inter.total,        unit: '车次', trend: `在途 ${inter.running} · 完毕 ${inter.done}` },
      { cls: 'orange', mode: 'road',  icon: ICONS.road,   label: '汽运直达', value: road.total,         unit: '车次', trend: `在途 ${road.running} · 完毕 ${road.done}` },
      { cls: 'green',                 icon: ICONS.plan,   label: '委托量',   value: fmtTons(planTons),  unit: '吨',   trend: `${trips.length} 车次计划合计` },
      { cls: 'cyan',                  icon: ICONS.arrive, label: '到达量',   value: fmtTons(actualTons), unit: '吨',  trend: `已到 ${arrived.length}/${trips.length} 车` },
    ];

    els.kpi.innerHTML = cards.map(c => `
      <div class="kpi-card ${c.cls}" ${c.mode ? `data-mode="${c.mode}" title="点击查看${c.label}的详细车次"` : ''}>
        <div class="kpi-icon ${c.cls}">${c.icon}</div>
        <div class="kpi-info">
          <div class="kpi-label">${c.label}</div>
          <div class="kpi-value">${c.value}<span class="kpi-unit">${c.unit}</span></div>
          <div class="kpi-trend">${c.trend}</div>
        </div>
      </div>`).join('');
  }

  // ===== 视角切换：客户端隐藏 KPI 面板、显示「大宗物流运输流程」可视化；运营端保持原样 =====
  function isClientRole() {
    const user = window.HZAuth && window.HZAuth.user;
    return !!(user && user.role !== 'ops');
  }

  function applyRoleView() {
    const client = isClientRole();
    if (els.kpi) els.kpi.style.display = client ? 'none' : '';
    if (els.flow) els.flow.hidden = !client;
    // 客户端视角：隐藏运营端模块头图，面板标题改为客户端文案，
    // 隐藏车次面板内独立订单查询行（由「订单查询」面板统一驱动）
    if (els.hero) els.hero.style.display = client ? 'none' : '';
    if (els.osTitle) els.osTitle.textContent = client ? '订单查询' : '订单车次统计';
    if (els.tripTitle) els.tripTitle.textContent = client ? '车次运输进度' : '车次实时进度';
    if (els.orderInput && els.orderInput.parentElement) {
      els.orderInput.parentElement.style.display = client ? 'none' : '';
    }
  }

  // ===== 客户端流程可视化（1:1 还原设计图：白底深蓝卡片流 + 车辆插画 + 轨道胶囊）=====

  // 链路阶段名
  const TV_STAGES = {
    road: ['汽车出港', '汽车在途', '汽车入库'],
    rail: ['火车出港', '火车在途', '火车入库'],
  };

  // 车辆插画（集装箱卡车 / 蒸汽机车 / 仓库）
  const TV_ILLU = {
    truck: `<svg viewBox="0 0 120 64" fill="none">
      <ellipse cx="60" cy="58" rx="52" ry="4" fill="#DBE7FB"/>
      <rect x="14" y="12" width="58" height="30" rx="3" fill="#F08C1A"/>
      <rect x="14" y="12" width="58" height="7" fill="#DE7A08"/>
      <rect x="74" y="18" width="22" height="24" rx="3" fill="#E9EEF6"/>
      <rect x="97" y="24" width="13" height="12" rx="2" fill="#E9EEF6"/>
      <rect x="99" y="26" width="9" height="6" rx="1.5" fill="#2B6CB0"/>
      <path d="M78 18v24M85 18v24" stroke="#C4D2E8" stroke-width="1.5"/>
      <circle cx="30" cy="48" r="7" fill="#1D2939"/><circle cx="30" cy="48" r="3" fill="#B9C4D4"/>
      <circle cx="48" cy="48" r="7" fill="#1D2939"/><circle cx="48" cy="48" r="3" fill="#B9C4D4"/>
      <circle cx="100" cy="48" r="7" fill="#1D2939"/><circle cx="100" cy="48" r="3" fill="#B9C4D4"/>
    </svg>`,
    house: `<svg viewBox="0 0 120 64" fill="none">
      <ellipse cx="60" cy="58" rx="52" ry="4" fill="#DBE7FB"/>
      <path d="M18 28 60 8l42 20v4H18z" fill="#1E5BD6"/>
      <rect x="22" y="30" width="76" height="24" fill="#E9EEF6"/>
      <rect x="22" y="30" width="76" height="3" fill="#C4D2E8"/>
      <rect x="46" y="34" width="28" height="20" rx="1" fill="#7BA3E8"/>
      <path d="M48 38h24M48 43h24M48 48h24" stroke="#3B82F6" stroke-width="1.5"/>
      <rect x="28" y="42" width="11" height="11" fill="#F08C1A"/>
      <rect x="28" y="42" width="11" height="4" fill="#DE7A08"/>
      <rect x="81" y="42" width="11" height="11" fill="#F08C1A"/>
      <rect x="81" y="42" width="11" height="4" fill="#DE7A08"/>
    </svg>`,
    steam: `<svg viewBox="0 0 120 64" fill="none"><g transform="translate(120 0) scale(-1 1)">
      <ellipse cx="60" cy="58" rx="52" ry="4" fill="#DBE7FB"/>
      <rect x="16" y="14" width="34" height="28" rx="4" fill="#232B38"/>
      <rect x="23" y="6" width="9" height="10" rx="2" fill="#3A4656"/>
      <rect x="24" y="20" width="10" height="10" rx="2" fill="#C7D5EE"/>
      <rect x="50" y="24" width="26" height="14" rx="2" fill="#3A4656"/>
      <rect x="78" y="24" width="24" height="16" rx="3" fill="#232B38"/>
      <path d="M14 44h94" stroke="#101828" stroke-width="3"/>
      <circle cx="30" cy="50" r="6" fill="#101828"/><circle cx="30" cy="50" r="2.5" fill="#5A6B85"/>
      <circle cx="48" cy="50" r="6" fill="#101828"/><circle cx="48" cy="50" r="2.5" fill="#5A6B85"/>
      <circle cx="66" cy="50" r="6" fill="#101828"/><circle cx="66" cy="50" r="2.5" fill="#5A6B85"/>
      <circle cx="88" cy="50" r="6" fill="#101828"/><circle cx="88" cy="50" r="2.5" fill="#5A6B85"/>
    </g></svg>`,
  };

  // 胶囊 / 汇总条小图标
  const TV_ICO = {
    truck: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><rect x="1.5" y="7" width="12" height="8" rx="1"/><path d="M13.5 10h4l3 3v2h-7z"/><circle cx="6" cy="17.5" r="1.8"/><circle cx="17" cy="17.5" r="1.8"/><path d="M7.8 17.5h7.4"/></svg>',
    train: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><rect x="5" y="3" width="14" height="13" rx="2.5"/><path d="M5 9.5h14"/><path d="M9 13h.01M15 13h.01"/><path d="M8.5 16 6.5 20M15.5 16l2 4"/><path d="M7 21h10"/></svg>',
    box: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M12 2 21 7v10l-9 5-9-5V7z"/><path d="M12 12 3 7m9 5 9-5m-9 5v10" stroke="#fff" stroke-width="1.4"/></svg>',
    home: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 21V9l9-5 9 5v12"/><path d="M7 21v-8h10v8"/><path d="M7 17h10"/></svg>',
  };

  // 车次三段进度：0 待发出 → 1 在途（已发出未到库）→ 2 已入库
  function tvPhaseOf(t) {
    return isDone(t) ? 2 : (store.isDeparted(t) ? 1 : 0);
  }

  // 单条链路行：三段卡片（标题 + 大数字 + 插画）+ 轨道胶囊行
  // metrics: { depart 计划吨数, transit 在途吨数, arrive 已入库吨数 }（由真实车次组计算）
  function tvChainRow(t, no, kind, metrics) {
    const stage = TV_STAGES[kind];
    const ico = kind === 'road' ? TV_ICO.truck : TV_ICO.train;
    const metric = v => `<div class="tv-metric"><b>${fmtTons(v)}</b><span class="unit">吨</span></div>`;

    const railPill = (label, withNo) =>
      `<div class="tv-rail-cell"><span class="tv-pill">${withNo ? `<span class="tv-no">TR-${String(no).padStart(2, '0')}</span>` : ''}<span class="tv-vehicle-ico">${ico}</span>${label}</span></div>`;

    return `
      <div class="tv-row">
        <div class="tv-steps">
          <div class="tv-step">
            <div class="tv-card">
              <div class="tv-card-info">
                <div class="tv-card-title"><span>${stage[0]}</span></div>
                ${metric(metrics.depart)}
              </div>
              <div class="tv-illu">${TV_ILLU[kind === 'road' ? 'truck' : 'steam']}</div>
            </div>
          </div>
          <div class="tv-step">
            <div class="tv-card">
              <div class="tv-card-info">
                <div class="tv-card-title"><span>${stage[1]}</span></div>
                ${metric(metrics.transit)}
              </div>
              <div class="tv-illu">${TV_ILLU[kind === 'road' ? 'truck' : 'steam']}</div>
            </div>
          </div>
          <div class="tv-step">
            <div class="tv-card">
              <div class="tv-card-info">
                <div class="tv-card-title"><span>${stage[2]}</span></div>
                ${metric(metrics.arrive)}
              </div>
              <div class="tv-illu">${TV_ILLU.house}</div>
            </div>
          </div>
        </div>
        <div class="tv-rail">
          ${railPill(stage[0], true)}
          ${railPill(stage[1], false)}
          ${railPill(stage[2], false)}
        </div>
      </div>`;
  }

  // 渲染一条链路区块（kind: road / rail），进行中在前、最多展示 4 批
  // srcTrips: 参与合计的真实车次组（聚合展示时与 rows 不同）
  function tvRenderChain(kind, trips, bodyEl, noteEl, srcTrips) {
    if (!bodyEl) return;
    if (!trips.length) {
      bodyEl.innerHTML = `<div class="tv-empty">暂无${kind === 'road' ? '公路' : '铁路'}运输车次</div>`;
      if (noteEl) noteEl.textContent = '';
      return;
    }
    const src = srcTrips && srcTrips.length ? srcTrips : trips;
    const num = v => Number(v) || 0;
    const metrics = {
      depart: src.reduce((s, t) => s + num(t.tons), 0),
      transit: src.filter(t => tvPhaseOf(t) === 1).reduce((s, t) => s + num(t.tons), 0),
      arrive: src.reduce((s, t) => s + (t.actualTons != null ? num(t.actualTons) : 0), 0),
    };
    const sorted = trips.slice()
      .sort((a, b) => (tvPhaseOf(b) === 2) - (tvPhaseOf(a) === 2) || (b.time || 0) - (a.time || 0));
    const shown = sorted.slice(0, 4);
    bodyEl.innerHTML = shown.map((t, i) => tvChainRow(t, i + 1, kind, metrics)).join('');
    if (noteEl) {
      noteEl.textContent = sorted.length > shown.length
        ? `共 ${sorted.length} 批 · 当前展示最近 ${shown.length} 批`
        : `共 ${sorted.length} 批`;
    }
  }

  // 顶部统计条：总运量 / 公路运量 / 铁路运量 / 在途批次 / 入库完成率
  function tvRenderStats(trips) {
    if (!els.tvStats) return;
    const sum = list => fmtTons(list.reduce((s, t) => s + (Number(t.tons) || 0), 0));
    const roadTons = sum(trips.filter(t => t.mode === 'road'));
    const railTons = sum(trips.filter(t => t.mode !== 'road'));
    const transitTons = trips.filter(t => tvPhaseOf(t) === 1).reduce((s, t) => s + (Number(t.tons) || 0), 0);
    const done = trips.filter(t => tvPhaseOf(t) === 2).length;
    const rate = trips.length ? Math.round(done / trips.length * 100) + '%' : '—';
    const dash = trips.length ? null : '—';
    const icon = '<span class="tv-stat-icon"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 17l6-6 4 4 8-8"/><path d="M15 7h6v6"/></svg></span>';
    const unit = u => trips.length ? `<span class="unit">${u}</span>` : '';
    els.tvStats.innerHTML = [
      `${icon}总运量 <b>${dash || fmtTons(roadTons + railTons)}</b>${unit('吨')}`,
      `${icon}公路运输 <b>${dash || roadTons}</b>${unit('吨')}`,
      `${icon}铁路运输 <b>${dash || railTons}</b>${unit('吨')}`,
      `${icon}未授权 <b>${dash || 0}</b>${unit('吨')}`,
      `${icon}在途吨数 <b>${dash || fmtTons(transitTons)}</b>${unit('吨')}`,
      `${icon}入库完成率 <b>${rate}</b>`,
    ].map(s => `<div class="tv-stat">${s}</div>`).join('');
  }

  // 底部全程可视化汇总条
  function tvRenderSummary(trips) {
    if (!els.tvSummary) return;
    const sum = list => fmtTons(list.reduce((s, t) => s + (Number(t.tons) || 0), 0));
    const road = trips.filter(t => t.mode === 'road');
    const rail = trips.filter(t => t.mode !== 'road');
    const done = trips.filter(t => tvPhaseOf(t) === 2);
    // 综合损耗率：已过磅车次亏吨率均值（无数据展示 —）
    const rated = done.filter(t => store.lossRate(t) != null);
    const avgLoss = rated.length
      ? (rated.reduce((s, t) => s + store.lossRate(t), 0) / rated.length).toFixed(2) + '%'
      : '—';
    const doneTons = done.reduce((s, t) => s + (Number(t.actualTons) || 0), 0);
    const arrow = `<span class="tv-sum-arrow"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M5 12h13M12 6l6 6-6 6"/></svg></span>`;
    const item = (ico, label, val) => `<span class="tv-sum-item"><span class="tv-vehicle-ico">${ico}</span>${label}<b>${val}</b></span>`;
    els.tvSummary.innerHTML = [
      '<span class="tv-sum-label">实际运输</span>',
      item(TV_ICO.truck, '公路', `${sum(road)}吨`),
      item(TV_ICO.train, '铁路', `${sum(rail)}吨`),
      item(TV_ICO.box, '综合损耗率', avgLoss),
      item(TV_ICO.home, '入库', `${fmtTons(doneTons)}吨`),
    ].join(arrow);
  }

  // 批次合并：一个订单对应一个批次——公路/铁路多车次各聚合成一行，卡片数据取合计
  function tvAggregateTrips(list) {
    const byTime = list.slice().sort((a, b) => (a.time || 0) - (b.time || 0));
    const first = byTime[0];
    const active = list.find(t => tvPhaseOf(t) === 1)
      || list.slice().sort((a, b) => (b.nodeIndex || 0) - (a.nodeIndex || 0))[0];
    const num = v => v == null ? 0 : (Number(v) || 0);
    return {
      id: first.id,
      cargo: [...new Set(list.map(t => (t.cargo || '').trim()).filter(Boolean))].join('、'),
      tons: list.reduce((s, t) => s + num(t.tons), 0),
      time: first.time,
      from: first.from,
      to: first.to,
      mode: first.mode || 'rail',
      nodeIndex: active ? active.nodeIndex : 0,
      actualTons: list.some(t => t.actualTons != null) ? list.reduce((s, t) => s + num(t.actualTons), 0) : null,
      loadedTons: list.some(t => t.loadedTons != null) ? list.reduce((s, t) => s + num(t.loadedTons), 0) : null,
    };
  }

  // 渲染客户端流程可视化：仅在客户端视角执行；未选订单时数据空白，选订单后展示该订单链路
  function renderFlow() {
    if (!els.flow || els.flow.hidden) return;
    const q = statQuery.trim().toUpperCase();
    const trips = q ? state.trips.filter(t => String(t.orderId || '').toUpperCase() === q) : [];

    tvRenderStats(trips);

    if (!q) {
      if (els.roadBody) els.roadBody.innerHTML = '<div class="tv-empty">暂无数据 · 请先在上方 <b>「订单车次统计」</b> 输入订单号查询，流程图将展示该订单的公路 / 铁路运输链路</div>';
      if (els.railBody) els.railBody.innerHTML = '';
      if (els.roadNote) els.roadNote.textContent = '';
      if (els.railNote) els.railNote.textContent = '';
      if (els.tvSummary) els.tvSummary.innerHTML = '';
      return;
    }
    if (!trips.length) {
      if (els.roadBody) els.roadBody.innerHTML = `<div class="tv-empty">订单 <b>${esc(q)}</b> 暂无运输车次</div>`;
      if (els.railBody) els.railBody.innerHTML = '';
      if (els.roadNote) els.roadNote.textContent = '';
      if (els.railNote) els.railNote.textContent = '';
      if (els.tvSummary) els.tvSummary.innerHTML = '';
      return;
    }

    // 公路 / 铁路运输：一个订单对应一个批次，多车次合并为一行，卡片大数字为该订单合计
    const roadTrips = trips.filter(t => t.mode === 'road');
    tvRenderChain('road', roadTrips.length ? [tvAggregateTrips(roadTrips)] : [], els.roadBody, els.roadNote, roadTrips);
    if (els.roadNote) els.roadNote.textContent = roadTrips.length > 1 ? `共 ${roadTrips.length} 车次 · 已按订单合并展示` : '';
    const railTrips = trips.filter(t => t.mode === 'rail' || t.mode === 'inter');
    tvRenderChain('rail', railTrips.length ? [tvAggregateTrips(railTrips)] : [], els.railBody, els.railNote, railTrips);
    if (els.railNote) els.railNote.textContent = railTrips.length > 1 ? `共 ${railTrips.length} 车次 · 已按订单合并展示` : '';
    tvRenderSummary(trips);
  }

  // 点击 KPI 卡片：跳转车次实时进度页（按该运输方式筛选；若已查询订单则同时带上订单号）
  if (els.kpi) els.kpi.addEventListener('click', e => {
    const card = e.target.closest('.kpi-card[data-mode]');
    if (!card) return;
    const params = new URLSearchParams();
    if (card.dataset.mode && card.dataset.mode !== 'all') params.set('mode', card.dataset.mode);
    const q = statQuery.trim();
    if (q) params.set('order', q);
    location.href = '/transport/progress.html' + (params.toString() ? '?' + params.toString() : '');
  });

  // ===== 订单车次统计：按订单号筛选 KPI 与通道卡（仅调度看板，不弹结果面板）=====
  const osInput = document.getElementById('os-input');
  const osBtn = document.getElementById('os-btn');
  const osClear = document.getElementById('os-clear');
  const osList = document.getElementById('os-suggestions');

  // 客户端联动：「订单查询」面板为唯一订单入口，同步驱动流程图与下方车次列表
  function syncClientOrderQuery(q) {
    if (!isClientRole()) return;
    statQuery = q;
    if (osInput) osInput.value = q;
    orderQuery = q;
    if (els.orderInput) els.orderInput.value = q;
    renderFlow();
    renderKpi();
    renderList();
  }

  // 应用订单查询：KPI 与通道卡仅统计该订单名下车次；客户端流程图与车次列表同步切换
  function applyOrderStat() {
    const q = (osInput?.value || '').trim().toUpperCase();
    const exists = q && state.trips.some(t => (t.orderId || '').toUpperCase() === q);
    statQuery = exists ? q : '';
    renderKpi();
    renderChannels();
    renderFlow();
    syncClientOrderQuery(statQuery);
  }

  // 订单号输入建议（与全局车次订单号同步）
  function renderOrderStatSuggestions() {
    if (!osList) return;
    osList.innerHTML = [...new Set(state.trips.map(t => (t.orderId || '').trim()).filter(Boolean))]
      .map(id => `<option value="${esc(id)}"></option>`).join('');
  }

  if (osBtn) osBtn.addEventListener('click', applyOrderStat);
  if (osClear) osClear.addEventListener('click', () => {
    osInput.value = '';
    applyOrderStat();
  });
  if (osInput) osInput.addEventListener('keydown', e => {
    if (e.key === 'Enter') {
      e.preventDefault();
      applyOrderStat();
    }
  });

  // ===== 渲染：通道模式节点分布（各节点当前车次数，直观展示"到达哪一步"；仅调度看板）=====
  // 调度看板已移除通道卡区块：els.channel 为空时本函数不渲染（保留供 KPI 联动调用）
  function renderChannels() {
    if (!els.channel) return;
    const trips = visibleTrips();
    // 预设三种模式；存在自定义车次时追加自定义通道卡
    const keys = MODE_KEYS.slice();
    if (trips.some(t => t.mode === 'custom')) keys.push('custom');

    els.channel.innerHTML = keys.map(key => {
      const m = MODES[key];
      const list = trips.filter(t => t.mode === key);

      // 自定义通道：各车次节点链不同，按车次列出当前节点
      if (key === 'custom') {
        return `
          <div class="channel-card">
            <div class="channel-head">
              <span class="mode-badge custom">${m.name}</span>
              <span class="channel-count">${list.length} 车次</span>
            </div>
            <div class="custom-trip-list">
              ${list.map(t => `
                <div class="custom-trip">
                  <span>${esc(t.id)}</span>
                  <span class="cur">${esc(store.getNodes(t)[t.nodeIndex] || '-')}</span>
                </div>`).join('')}
            </div>
          </div>`;
      }

      // 按节点下标计数（公铁联运存在两个"到达"节点，须按下标而非名称统计）
      const counts = m.nodes.map((_, i) => list.filter(t => t.nodeIndex === i).length);
      // 汽运节点吨数：运输中=该车已拉合计；运输完毕=到库合计（人工填报）
      const nodeTonsHTML = i => {
        if (key !== 'road') return '';
        const sub = list.filter(t => t.nodeIndex === i);
        if (!sub.length) return '';
        if (i === 1) {
          const loaded = sub.reduce((s, t) => s + (Number(t.loadedTons) || 0), 0);
          return loaded ? `<span class="node-tons">已拉 ${fmtTons(loaded)}吨</span>` : '';
        }
        if (i === m.nodes.length - 1) {
          const actual = sub.reduce((s, t) => s + (Number(t.actualTons) || 0), 0);
          return actual ? `<span class="node-tons">到库 ${fmtTons(actual)}吨</span>` : '';
        }
        return '';
      };
      return `
        <div class="channel-card">
          <div class="channel-head">
            <span class="mode-badge ${key}">${m.name}</span>
            <span class="channel-count">${list.length} 车次</span>
          </div>
          <div class="channel-nodes">
            ${m.nodes.map((n, i) => `
              <div class="node-chip ${counts[i] ? 'active' : ''}">
                <span class="node-name">${n}</span>
                <span class="node-count">${counts[i]}</span>
                ${nodeTonsHTML(i)}
              </div>`).join('')}
          </div>
        </div>`;
    }).join('');
  }

  // ===== 渲染：车次进度列表（人工维护）=====
  function tripItemHTML(t) {
    const done = isDone(t);
    // 订单号：已关联则显示可点击链接（点击即查询该订单），否则显示未关联
    const orderPart = t.orderId
      ? `<a class="order-link" data-order="${esc(t.orderId)}" title="点击查询该订单名下车次">订单 ${esc(t.orderId)}</a> · `
      : '<span class="order-none">未关联订单</span> · ';
    // 已拉吨数（运输中人工填报）；到库吨数与亏吨率由 lossPartHTML 展示
    const tonHTML = t.loadedTons != null ? ` <span class="trip-tons">已拉 ${fmtTons(t.loadedTons)}吨</span>` : '';
    return `
      <div class="trip-item">
        <div class="trip-info">
          <div class="trip-id-row">
            <span class="trip-id">${esc(t.id)}</span>
            <span class="mode-badge ${t.mode}">${store.modeName(t)}</span>
            <span class="trip-status ${done ? 'done' : 'running'}">${done ? '已完成' : '进行中'}</span>
          </div>
          <div class="trip-meta">${orderPart}${esc(t.from)} → ${esc(t.to)} · ${esc(t.cargo)} ${t.tons}吨${tonHTML}${lossPartHTML(t)}</div>
        </div>
        <div class="trip-stepper">${store.stepperHTML(t)}</div>
        <div class="trip-time">${hhmm(t.time)}</div>
      </div>`;
  }

  function renderList() {
    if (!els.list) return;   // 调度看板已移除进度面板，仅独立进度页渲染列表
    // 客户端：未选订单时展示空白提示，不展示全部车次
    if (isClientRole() && !orderQuery.trim()) {
      if (els.orderBar) { els.orderBar.hidden = true; els.orderBar.innerHTML = ''; }
      els.list.innerHTML = '<div class="trip-empty">请先在上方「订单查询」输入订单号，查看对应车次运输进度</div>';
      return;
    }
    // 订单号查询优先：查询状态下显示该订单名下全部车次（忽略方式筛选）
    const q = orderQuery.trim().toUpperCase();
    const list = state.trips
      .filter(t => q ? (t.orderId || '').toUpperCase() === q : (filterMode === 'all' || t.mode === filterMode))
      .slice()
      // 进行中在前，节点越靠前越上，其余按更新时间倒序
      .sort((a, b) => (isDone(a) - isDone(b)) || (a.nodeIndex - b.nodeIndex) || (b.time - a.time));

    renderOrderBar(q, list);
    els.list.innerHTML = list.length
      ? list.map(tripItemHTML).join('')
      : '<div class="trip-empty">暂无车次</div>';
  }

  // 查询结果条：订单名下车次统计（含计划/到货总重量与亏吨率）+ 清除查询
  function renderOrderBar(q, list) {
    if (!q) {
      els.orderBar.hidden = true;
      els.orderBar.innerHTML = '';
      return;
    }
    const running = list.filter(t => !isDone(t)).length;

    // 重量统计：计划总重按全部车次；亏吨率按已到货车次计算
    const arrived = list.filter(t => t.actualTons != null);
    const plan = list.reduce((s, t) => s + (Number(t.tons) || 0), 0);
    const actual = arrived.reduce((s, t) => s + (Number(t.actualTons) || 0), 0);
    const arrivedPlan = arrived.reduce((s, t) => s + (Number(t.tons) || 0), 0);
    const rate = arrived.length ? (arrivedPlan - actual) / arrivedPlan * 100 : null;
    const rateText = rate == null ? '—'
      : rate < 0 ? `溢吨 ${Math.abs(rate).toFixed(2)}%` : `亏吨率 ${rate.toFixed(2)}%`;
    const rateCls = rate == null ? '' : rate > LOSS_THRESHOLD ? 'bad' : 'ok';

    els.orderBar.hidden = false;
    els.orderBar.innerHTML = `
      <span class="order-bar-label">订单 <b>${esc(q)}</b> 名下车次</span>
      <span class="order-bar-stat">共 ${list.length} 车次 · 在途 ${running} · 完毕 ${list.length - running}</span>
      <span class="order-bar-stat">计划总重 ${fmtTons(plan)}吨 · 到货 ${fmtTons(actual)}吨（${arrived.length}/${list.length} 车）· <span class="loss-rate ${rateCls}">${rateText}</span></span>
      <button type="button" class="order-bar-clear">清除查询</button>`;
  }

  // 订单号输入建议：直读业务订单台账全部订单（含尚未发运车次的订单）
  // 台账不可用时降级为「现有车次的关联订单」
  function renderOrderSuggestions() {
    if (!els.orderSuggestions) return;
    let ids = [];
    try {
      ids = (store.ledgerOrderOptions() || []).map(o => o.code).filter(Boolean);
    } catch (e) { /* 降级 */ }
    if (!ids.length) {
      ids = [...new Set(state.trips.map(t => (t.orderId || '').trim()).filter(Boolean))];
    }
    els.orderSuggestions.innerHTML = ids.map(id => `<option value="${esc(id)}"></option>`).join('');
  }

  function renderAll() {
    applyRoleView();
    renderKpi();
    renderFlow();
    renderOrderSuggestions();
    renderOrderStatSuggestions();
    renderList();
    if (els.lastUpdate) els.lastUpdate.textContent = hhmmss(Date.now());
  }

  // 登录角色就绪后重渲染：客户端切换为流程可视化视角，并修正菜单选中态
  document.addEventListener('hz:auth-ready', () => {
    applyRoleView();
    renderFlow();
    setActiveNav();
  });

  // 设置筛选方式：同步筛选栏选中态并重渲染列表（KPI 跳转与手动点击共用）
  function setFilterMode(mode) {
    filterMode = mode;
    if (filterTabs) filterTabs.querySelectorAll('.tab')
      .forEach(b => b.classList.toggle('active', b.dataset.mode === mode));
    renderList();
  }

  // ===== 方式筛选（两个页面均有筛选栏）=====
  const filterTabs = document.getElementById('filter-tabs');
  if (filterTabs) filterTabs.addEventListener('click', e => {
    const btn = e.target.closest('.tab');
    if (!btn) return;
    setFilterMode(btn.dataset.mode);
  });

  // ===== 订单号查询 =====
  function doOrderSearch() {
    orderQuery = els.orderInput.value.trim();
    renderList();
  }

  if (els.orderBtn) els.orderBtn.addEventListener('click', doOrderSearch);

  if (els.orderInput) els.orderInput.addEventListener('keydown', e => {
    if (e.key === 'Enter') {
      e.preventDefault();
      doOrderSearch();
    }
  });

  // 清除查询
  if (els.orderBar) els.orderBar.addEventListener('click', e => {
    if (!e.target.closest('.order-bar-clear')) return;
    orderQuery = '';
    els.orderInput.value = '';
    renderList();
    syncClientOrderQuery('');
  });

  // 点击车次行内的订单号链接，直接查询该订单（仅独立进度页有列表）
  if (els.list) els.list.addEventListener('click', e => {
    const link = e.target.closest('.order-link');
    if (!link) return;
    orderQuery = link.dataset.order;
    els.orderInput.value = orderQuery;
    renderList();
    syncClientOrderQuery(orderQuery);
  });

  // ===== 数据同步（人工维护模式）：每 5 秒直拉最新车次数据，不做任何自动推进 =====
  // 拉取失败保持当前画面（HZAPI 已 toast 提示），下一轮继续重试
  async function refreshData() {
    try {
      const data = await HZAPI.get('/api/trips');  // {seq, trips}
      if (data && Array.isArray(data.trips)) {
        state = { seq: data.seq || 0, trips: data.trips };
        renderAll();
      }
    } catch (e) { /* 保持当前画面 */ }
  }

  // 启动：等 HZDB 缓存基座就绪后装载车次数据，再初始化定时同步与渲染
  async function boot() {
    await HZDB.ready();
    state = store.load();
    // 从调度看板 KPI 卡跳转而来：按 URL mode 参数预筛选（如 progress.html?mode=rail）
    const urlMode = new URLSearchParams(location.search).get('mode');
    if (urlMode && ['all'].concat(MODE_KEYS, ['custom']).indexOf(urlMode) !== -1) {
      setFilterMode(urlMode);
    }
    // 从订单车次统计「查看详细进度」跳转而来：预填订单号查询（如 progress.html?order=SO1013-001）
    const urlOrder = new URLSearchParams(location.search).get('order');
    if (urlOrder && els.orderInput) {
      orderQuery = urlOrder.trim();
      els.orderInput.value = orderQuery;
    }
    // 客户端物流跟踪：URL order 参数直接作为订单车次统计查询（流程图立即可见）
    if (urlOrder && osInput) {
      osInput.value = urlOrder.trim();
      applyOrderStat();
    }
    renderAll();
    setInterval(refreshData, 5000);
  }
  boot();
})();
