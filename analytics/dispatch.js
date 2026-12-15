// ===== 调度数据分析（输入订单号 → 分析该订单全部运输数据）=====
// 数据来源（PostgreSQL，经 HZDB 缓存基座装载；每 8 秒直拉 API 刷新保持跨页同步）：
//   调度车次   /api/trips（与调度看板/信息录入共享）
//   仓储出库   /api/ioRecords（进销存台账流水，r.order 关联订单号）
//   订单管理   /api/ledger（订单台账：order_code + cargo_qty，总委托量由此下达）
// 口径：
//   出港＝车次已过「发出」节点（rail/inter 下标≥4，road 下标≥1）
//   在途＝已发出且未到库；入库＝已到库（优先取实际到货吨 actualTons）
//   出库＝仓储出库记录（type 'out'）按订单号合计
// 订单号全集＝调度车次 ∪ 订单管理 ∪ 仓储出库，自动汇总，无需登记
(function () {
  'use strict';

  const NAV_PATH = '运输调度管理 / 调度数据分析';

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
  const navbar = document.getElementById('navbar');
  if (navbar && navbar.children.length) setActiveNav();
  else document.addEventListener('navbar:loaded', setActiveNav, { once: true });

  /* ==================== 数据层 ==================== */

  // 页面内存缓存（boot 时从 HZDB 缓存装载，轮询时经 API 刷新）
  const cache = { trips: [], ios: [], ledger: [] };

  // 节点链（与 transport/trips-store.js 保持一致；发出下标 / 终态下标由此推导）
  const NODES = {
    rail: ['请车', '批复', '装载中', '装载完毕', '发出', '到达', '卸车', '卸车完毕', '到库'],
    inter: ['请车', '批复', '装载中', '装载完毕', '发出', '到达', '短倒', '到达', '到库'],
    road: ['发出', '运输中', '运输完毕'],
  };
  const SENT_IDX = { rail: 4, inter: 4, road: 1 };
  const MODE_NAME = { rail: '沧港直达', inter: '公铁联运', road: '汽运直达' };

  function loadTrips() {
    return Array.isArray(cache.trips) ? cache.trips : [];
  }

  function loadIoRecords() {
    return Array.isArray(cache.ios) ? cache.ios : [];
  }

  // 轮询刷新：直拉最新数据（调度车次 / 仓储出入库 / 订单管理），失败静默待下轮重试
  async function refreshData() {
    try {
      const [tripsData, ios, ledger] = await Promise.all([
        HZAPI.get('/api/trips'),
        HZAPI.get('/api/ioRecords'),
        HZAPI.get('/api/ledger'),
      ]);
      if (tripsData && Array.isArray(tripsData.trips)) cache.trips = tripsData.trips;
      if (Array.isArray(ios)) cache.ios = ios;
      if (Array.isArray(ledger)) cache.ledger = ledger;
      renderAll();
    } catch (e) { /* 网络/服务异常：保留现场，下一轮重试 */ }
  }

  /* ==================== 工具 ==================== */

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  // 吨数展示（自带单位）：≥1000 吨折万吨（最多 2 位小数），否则 X吨
  function fmtTon(n) {
    const v = Number(n) || 0;
    if (Math.abs(v) >= 1000) return (v / 10000).toFixed(2).replace(/\.?0+$/, '') + '万吨';
    return (Math.round(v * 100) / 100) + '吨';
  }

  function supplierName(id) {
    const list = HZDB.get('warehouses') || [];
    const s = list.find(x => x.id === id);
    return s ? s.name : '';
  }

  // 订单号全集：调度车次 ∪ 订单管理 ∪ 仓储出库（去重，订单号倒序＝新日期在前）
  function knownOrderIds() {
    const set = new Set();
    loadTrips().forEach(t => { const v = (t.orderId || '').trim(); if (v) set.add(v); });
    cache.ledger.forEach(o => { const v = (o.order_code || '').trim(); if (v) set.add(v); });
    loadIoRecords().forEach(r => { const v = (r.order || '').trim(); if (v) set.add(v); });
    return [...set].sort((a, b) => b.localeCompare(a));
  }

  // 总委托量：由订单管理（订单台账 ledger）下达（order_code → cargo_qty）
  function orderQtyByCode(orderId) {
    const key = (orderId || '').trim().toUpperCase();
    const src = cache.ledger.find(o => (o.order_code || '').trim().toUpperCase() === key);
    return src && src.cargo_qty != null && Number(src.cargo_qty) > 0 ? Number(src.cargo_qty) : null;
  }

  /* ==================== 订单分析核心 ==================== */

  // 单订单聚合：总运输量、出港（汽运/沧港直达/公铁联运）、在途（汽运/火运）、入库、出库
  function analyzeOrder(orderId, trips, ioRecords) {
    const res = {
      tripCount: 0,
      totalTons: 0,                              // 总运输量（全部车次计划吨合计）
      roadPort: 0, railPort: 0, interPort: 0,   // 出港：汽运 / 沧港直达(铁路) / 公铁联运
      roadTransit: 0, railTransit: 0,           // 在途：汽运 / 火运
      inbound: 0,                                // 入库（到库）
      factory: 0, ioCount: 0,                    // 出库（仓储出库）
      orderTrips: [], orderIos: [],              // 关联明细
    };
    const key = (orderId || '').trim();

    trips.forEach(t => {
      if ((t.orderId || '').trim() !== key) return;
      res.tripCount += 1;
      res.totalTons += Number(t.tons) || 0;
      res.orderTrips.push(t);
      const mode = NODES[t.mode] ? t.mode : null;
      const tons = Number(t.tons) || 0;

      if (mode) {
        const lastIdx = NODES[mode].length - 1;
        const sent = SENT_IDX[mode];
        const departed = t.nodeIndex >= sent;      // 已过「发出」＝出港
        const arrived = t.nodeIndex >= lastIdx;    // 已到终态＝入库
        if (mode === 'road') {
          if (departed) res.roadPort += tons;
          if (departed && !arrived) res.roadTransit += tons;
        } else {
          if (departed) res[mode === 'rail' ? 'railPort' : 'interPort'] += tons;
          if (departed && !arrived) res.railTransit += tons;
        }
        if (arrived) res.inbound += Number(t.actualTons != null ? t.actualTons : t.tons) || 0;
      } else {
        // 自定义通道：节点链在车次上，取「发出」位置，找不到则发出即出港
        const ns = Array.isArray(t.nodes) ? t.nodes : [];
        const sent = ns.indexOf('发出') >= 0 ? ns.indexOf('发出') : 0;
        const departed = t.nodeIndex >= sent;
        const arrived = t.nodeIndex >= ns.length - 1;
        if (departed) res.roadPort += tons;
        if (departed && !arrived) res.roadTransit += tons;
        if (arrived) res.inbound += Number(t.actualTons != null ? t.actualTons : t.tons) || 0;
      }
    });

    // 出库：仓储出库流水按订单号关联
    ioRecords.forEach(r => {
      if (r.type !== 'out') return;
      if ((r.order || '').trim() !== key) return;
      res.factory += Number(r.tons) || 0;
      res.ioCount += 1;
      res.orderIos.push(r);
    });

    res.portTotal = res.roadPort + res.railPort + res.interPort;
    res.transitTotal = res.roadTransit + res.railTransit;
    return res;
  }

  /* ==================== 页面状态 ==================== */

  let selectedOrderId = null;   // 当前分析的订单号（查询输入）

  /* ==================== 渲染 ==================== */

  // ① 查询建议（订单号全集）
  function renderSuggestions() {
    const dl = document.getElementById('order-suggestions');
    if (dl) dl.innerHTML = knownOrderIds().map(id => `<option value="${esc(id)}"></option>`).join('');
  }

  // ② 当前订单分析卡
  function renderDetail(orderId, trips, ioRecords) {
    const panel = document.getElementById('detail-panel');
    const subPanel = document.getElementById('detail-sub');
    const empty = document.getElementById('detail-empty');
    if (!orderId) {
      panel.hidden = true;
      subPanel.hidden = true;
      empty.hidden = false;
      return;
    }
    empty.hidden = true;
    panel.hidden = false;
    subPanel.hidden = false;

    const r = analyzeOrder(orderId, trips, ioRecords);
    const qty = orderQtyByCode(orderId);
    const pct = qty ? Math.min(100, Math.round(r.portTotal / qty * 100)) : 0;

    document.getElementById('detail-id').textContent = orderId;
    // 总委托量：由订单管理下达，只读展示
    document.getElementById('detail-qty').textContent = qty != null ? qty + ' 吨' : '待订单管理下达';
    document.getElementById('detail-bar').style.width = pct + '%';
    document.getElementById('detail-bar-tip').textContent = qty
      ? `出港进度 ${pct}%（出港 ${fmtTon(r.portTotal)} ÷ 委托 ${fmtTon(qty)}）· 共 ${r.tripCount} 车 · 仓储出库 ${r.ioCount} 笔`
      : `委托量待订单管理下达 · 共 ${r.tripCount} 车 · 仓储出库 ${r.ioCount} 笔`;

    document.getElementById('st-total').textContent = fmtTon(r.totalTons);
    document.getElementById('st-total-sub').textContent = `${r.tripCount} 车次计划吨合计`;

    document.getElementById('st-port').textContent = fmtTon(r.portTotal);
    document.getElementById('st-port-sub').innerHTML =
      `汽运 ${esc(fmtTon(r.roadPort))} · 火运 ${esc(fmtTon(r.railPort + r.interPort))}<br/>沧港直达 ${esc(fmtTon(r.railPort))} · 公铁联运 ${esc(fmtTon(r.interPort))}`;

    document.getElementById('st-transit').textContent = fmtTon(r.transitTotal);
    document.getElementById('st-transit-sub').innerHTML =
      `汽运在途 ${esc(fmtTon(r.roadTransit))}<br/>火运在途 ${esc(fmtTon(r.railTransit))}`;

    document.getElementById('st-inbound').textContent = fmtTon(r.inbound);
    document.getElementById('st-inbound-sub').textContent = '已到库（优先实际到货吨）';

    document.getElementById('st-factory').textContent = fmtTon(r.factory);
    document.getElementById('st-factory-sub').textContent = `仓储出库 ${r.ioCount} 笔（按订单号）`;

    // 关联车次明细
    const tripBody = document.getElementById('trip-body');
    tripBody.innerHTML = r.orderTrips.length
      ? r.orderTrips.slice().sort((a, b) => b.time - a.time).map(t => {
          const nodes = NODES[t.mode] || (Array.isArray(t.nodes) ? t.nodes : []);
          const node = nodes[t.nodeIndex] || `节点 ${t.nodeIndex}`;
          return `
          <tr>
            <td>${esc(t.id)}</td>
            <td>${esc(MODE_NAME[t.mode] || (t.mode === 'custom' ? '自定义' : t.mode))}</td>
            <td>${esc(t.from)} → ${esc(t.to)}</td>
            <td>${esc(t.cargo)}</td>
            <td class="num">${esc(fmtTon(t.tons))}</td>
            <td class="num">${t.loadedTons != null ? esc(fmtTon(t.loadedTons)) : '—'}</td>
            <td class="num">${t.actualTons != null ? esc(fmtTon(t.actualTons)) : '—'}</td>
            <td>${esc(node)}</td>
          </tr>`;
        }).join('')
      : '<tr><td colspan="8" class="sub-empty">该订单暂无调度车次</td></tr>';

    // 仓储出库明细
    const ioBody = document.getElementById('io-body');
    ioBody.innerHTML = r.orderIos.length
      ? r.orderIos.slice().sort((a, b) => b.createdAt - a.createdAt).map(rec => `
          <tr>
            <td>${esc(rec.date || '')}</td>
            <td>${esc(supplierName(rec.supId))}</td>
            <td>${esc(rec.ore)}</td>
            <td class="num">${esc(fmtTon(rec.tons))}</td>
            <td>${rec.steel ? esc(rec.steel) : '—'}</td>
            <td>${rec.note ? esc(rec.note) : '—'}</td>
          </tr>`).join('')
      : '<tr><td colspan="6" class="sub-empty">该订单暂无仓储出库记录（出库登记时填写订单号即可关联）</td></tr>';
  }

  // ③ 全部订单一览（自动汇总，点击行切换上方分析）
  function renderAllTable(trips, ioRecords) {
    const body = document.getElementById('all-body');
    const foot = document.getElementById('all-foot');
    const empty = document.getElementById('all-empty');
    const list = knownOrderIds();
    empty.hidden = list.length > 0;

    const total = { qty: 0, port: 0, transit: 0, inbound: 0, factory: 0 };
    body.innerHTML = list.map(orderId => {
      const r = analyzeOrder(orderId, trips, ioRecords);
      const qty = orderQtyByCode(orderId);
      if (qty != null) total.qty += qty;
      total.port += r.portTotal; total.transit += r.transitTotal;
      total.inbound += r.inbound; total.factory += r.factory;
      const pct = qty ? Math.min(100, Math.round(r.portTotal / qty * 100)) : null;
      return `
      <tr data-order="${esc(orderId)}" class="${orderId === selectedOrderId ? 'cur' : ''}">
        <td><a href="javascript:void(0)" data-act="pick">${esc(orderId)}</a></td>
        <td class="num">${qty != null ? esc(qty) : '—'}</td>
        <td class="num">${esc(fmtTon(r.portTotal))}</td>
        <td class="num">${esc(fmtTon(r.transitTotal))}</td>
        <td class="num">${esc(fmtTon(r.inbound))}</td>
        <td class="num">${esc(fmtTon(r.factory))}</td>
        <td class="num">${pct == null ? '—' : pct + '%'}</td>
      </tr>`;
    }).join('');

    foot.innerHTML = list.length ? `
      <tr>
        <td>合计（${list.length} 个订单）</td>
        <td class="num">${esc(fmtTon(total.qty))}</td>
        <td class="num">${esc(fmtTon(total.port))}</td>
        <td class="num">${esc(fmtTon(total.transit))}</td>
        <td class="num">${esc(fmtTon(total.inbound))}</td>
        <td class="num">${esc(fmtTon(total.factory))}</td>
        <td></td>
      </tr>` : '';
  }

  function renderAll() {
    const trips = loadTrips();
    const ioRecords = loadIoRecords();
    renderSuggestions();
    renderDetail(selectedOrderId, trips, ioRecords);
    renderAllTable(trips, ioRecords);
    // 回填查询框
    const input = document.getElementById('order-search');
    if (selectedOrderId && document.activeElement !== input) input.value = selectedOrderId;
  }

  /* ==================== 交互 ==================== */

  // ① 订单号查询：存在于调度车次 / 订单管理 / 仓储出库任一来源即可分析
  function doOrderSearch() {
    const input = document.getElementById('order-search');
    const q = input.value.trim();
    if (!q) { input.focus(); return; }
    if (!knownOrderIds().some(id => id.toUpperCase() === q.toUpperCase())) {
      alert(`未找到订单「${q}」：请核对订单号（可从调度车次 / 订单管理中确认）`);
      input.focus();
      return;
    }
    selectedOrderId = q;
    renderAll();
  }

  document.getElementById('btn-search').addEventListener('click', doOrderSearch);
  document.getElementById('order-search').addEventListener('keydown', e => {
    if (e.key === 'Enter') {
      e.preventDefault();
      doOrderSearch();
    }
  });

  // ③ 一览：点击行切换上方分析
  document.getElementById('all-body').addEventListener('click', e => {
    const pick = e.target.closest('[data-act="pick"]');
    if (!pick) return;
    selectedOrderId = pick.closest('tr').dataset.order;
    renderAll();
  });

  // ===== 初始化（数据从 PostgreSQL 装载；每 8 秒直拉 API 保持跨页同步） =====
  async function boot() {
    await HZDB.ready();
    cache.trips = HZDB.get('trips') || [];
    cache.ledger = HZDB.get('ledger') || [];
    cache.ios = HZDB.get('ioRecords') || [];
    renderAll();
    setInterval(refreshData, 8000);
  }

  boot();
})();
