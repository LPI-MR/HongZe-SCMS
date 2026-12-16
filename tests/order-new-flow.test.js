/* ============================================================
   订单管理模块 · 提交链路集成测试
   ------------------------------------------------------------
   运行：node --test tests/order-new-flow.test.js
   覆盖：新建订单提交端到端（订单落库 → 港口预填 → 运力预填）、
         海运航次自动同步（R1/AC-O09 vessel_info 9 项）、
         台账握手（FR-03）、状态机流转、订单删除级联、
         E8 幂等防重、E9 保存失败透传、o5 静态接线契约。
   环境说明：flow-data.js 为浏览器 IIFE（window.HZFlowData），
   Node 下以 mock 的 window 与 HZDB 数据基座（内存实现，遵循
   get 同步读 / put 全量替换 async 契约）模拟浏览器全局。
   ============================================================ */

'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

/* ---------- 浏览器全局模拟 ---------- */

// HZDB 数据基座模拟（common/hz-db.js 契约）：get 同步读（缺失 undefined）、
// put 全量替换（深拷贝模拟持久化往返）、remove 单条删
function makeHZDB() {
  const tables = {};
  return {
    ready: async () => tables,
    get: (key) => (Object.prototype.hasOwnProperty.call(tables, key) ? tables[key] : undefined),
    put: async (key, list) => {
      tables[key] = JSON.parse(JSON.stringify(list));
      return true;
    },
    remove: async (key, id) => {
      if (Array.isArray(tables[key])) tables[key] = tables[key].filter(x => String(x.id) !== String(id));
      return true;
    },
    putDict: async () => true,
    seq: () => 13,
    reset: () => { Object.keys(tables).forEach(k => delete tables[k]); },
  };
}

const mockHZDB = makeHZDB();

const ledgerCalls = [];   // 记录台账联动调用（FR-03 握手）
global.window = {
  HZDB: mockHZDB,
  HZUnits: {
    // 与 common/units.js 同口径：吨 → 万吨，非法/0 返回 null
    normalizeTo: (v, from, to) => {
      const n = Number(v);
      return Number.isFinite(n) && n > 0 ? n / 10000 : null;
    },
  },
  HZBusinessData: {
    syncFlowOrder: async order => ledgerCalls.push(order),
    removeFlowOrder: async id => ledgerCalls.push({ __removed: id }),
  },
};

global.window.HZFlowData = (() => {
  require('../business/flow/flow-data.js'); // 浏览器 IIFE 挂载到 window.HZFlowData
  return global.window.HZFlowData;
})();
const data = global.window.HZFlowData;
const D = require('../business/flow/order-new-data.js');

/* ---------- 复用夹具 ---------- */

const SUBJECT_OK = {
  ok: true,
  source: 'login',
  subject: { company: '泓泽宜通供应链管理有限公司', contact: '平台运营部', phone: '0310-8888888' },
};

// 复刻 order-new.js submitOrder 的完整提交链（除 toast/跳转）
async function submitChain(over) {
  const payload = Object.assign({
    mine: '力拓',
    category: 'PB粉、杨迪粉、罗布河粉',
    cargoName: 'PB粉',
    cargoQuality: '品位 62%',
    tonnage: '70000',
    price: '800.00',
    port: '黄骅港',
    arrivalAt: '2026-11-13T08:00',
    pickupTime: '2026-11-16',
    pickupPlan: '4000',
    customsNode: '2万吨报关',
    wharfs: ['矿石码头', '综合码头'],
    vessel: '远盛海 008',
    destination: { station: '武安站', yard: '河北陆港保税物流中心（保税堆场）', steel: '天铁集团' },
    vesselInfo: {
      company: '中远海运', scale: '5万吨级', type: '散堆船', route: '青岛—黄骅',
      runTime: '3天', seaPrice: '45元/吨', cycleTime: '7天', shipper: '发货方', consignee: '收货方',
    },
    plans: {
      triggered: true, missing: [], line: '沧港线', computed_at: '2026-11-13 10:00:00',
      channels: [{
        id: 'chan-rail_direct', mode: 'rail_direct', channelType: 'rail_direct', label: '铁路直达',
        path: '黄骅港 → 沧港线铁路直达 → 天铁集团', legs: [], totalCost: 79.1, totalAmount: 5537000,
        effSource: 'computed', missingLegs: [], carriers: { rail: '沧州沧港铁路有限公司', road: ['万合集团'] },
        warehouse: null, line: '沧港线', transferStation: '', qty: { qty: 20, unit: '列' },
      }],
      selectedChannelIds: ['chan-rail_direct'],
    },
  }, over || {});

  const res = D.validateForm(payload, SUBJECT_OK);
  assert.equal(res.ok, true, '提交前表单校验应通过');

  const order = D.buildOrder(payload, SUBJECT_OK);
  order.id = data.genOrderId();
  order.status = 'port'; // F6①：提交即进入「待港口」
  const nowIso = new Date().toISOString();
  order.createdAt = nowIso;
  order.updatedAt = nowIso;
  await data.saveOrder(order);                             // 落库 + 台账/航次联动
  await data.upsertPort(D.buildPortPrefill(order));        // 港口信息预填
  await data.upsertCapacities(order.id, D.buildCapacityFromChannels(order, data.genCapacityId)); // 运力预填（按勾选通道）
  return { payload, order, plansRes: payload.plans };
}

function oceanVoyages() {
  const v = mockHZDB.get('voyages');
  return Array.isArray(v) ? v : [];
}

/* ==================== 1. 提交端到端（F6③ / TBD-10） ==================== */

test('提交链路：订单落库为「待港口」且时间戳为 ISO', async () => {
  mockHZDB.reset();
  const { order } = await submitChain();
  const saved = data.getOrder(order.id);
  assert.ok(saved, '订单已落库');
  assert.equal(saved.status, 'port');
  assert.match(saved.createdAt, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/);
  assert.match(saved.updatedAt, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/);
  assert.equal(saved.trader, SUBJECT_OK.subject.company);
  assert.equal('draftMark' in saved, false); // AC-O04
});

test('提交链路：港口信息预填（TBD-10：港口名/码头首项/拥堵度正常）', async () => {
  mockHZDB.reset();
  const { order } = await submitChain();
  const port = data.getPort(order.id);
  assert.ok(port, '港口记录已生成');
  assert.equal(port.orderId, order.id);
  assert.equal(port.portName, '黄骅港');
  assert.equal(port.wharf, '矿石码头');
  assert.equal(port.congestion, 'normal');
  assert.equal(port.waitHours, 0);
});

test('提交链路：运力方案按已勾选通道预填实价行（不再生成空行）', async () => {
  mockHZDB.reset();
  const { order } = await submitChain();
  const rows = data.listCapacities(order.id);
  assert.equal(rows.length, 1); // 仅勾选的 1 条通道组合
  const r = rows[0];
  assert.equal(r.orderId, order.id);
  assert.equal(r.channelType, 'rail_direct');
  assert.equal(r.chanId, 'chan-rail_direct');
  assert.equal(r.origin, '黄骅港');
  assert.equal(r.price, 79.1);          // 实价随组合带入
  assert.equal(r.plannedQty, 70000);
  assert.equal(r.leadTime, 20);
  assert.equal(r.carrier, '沧州沧港铁路有限公司');
});

/* ==================== 2. 海运航次联动（R1 / AC-O09） ==================== */

test('海运联动：船名+货量齐备时自动生成航次，vessel_info 9 项随单同步（AC-O09）', async () => {
  mockHZDB.reset();
  const { order } = await submitChain();
  const voyages = oceanVoyages().filter(v => v.flow_ref === order.id);
  assert.equal(voyages.length, 1, '按 flow_ref 幂等生成 1 条航次');
  const rec = voyages[0];
  assert.match(rec.voyage_code, /^S-\d{3}$/);
  assert.equal(rec.vessel_name, '远盛海 008');
  assert.equal(rec.discharge_port, '黄骅港');
  assert.equal(rec.cargo_type, 'PB粉');
  assert.equal(rec.mine_name, '力拓');
  assert.equal(rec.quantity, 7); // 70000 吨 = 7 万吨
  assert.equal(rec.status, 'pending'); // 海运侧状态由海运模块维护
  assert.ok(rec.remark.indexOf(order.id) >= 0);
  const keys = Object.keys(rec.vessel_info || {});
  assert.deepEqual(keys.sort(), ['company', 'consignee', 'cycleTime', 'route', 'runTime', 'scale', 'seaPrice', 'shipper', 'type'].sort());
  assert.equal(rec.vessel_info.company, '中远海运');
  assert.equal(rec.vessel_info.consignee, '收货方');
});

test('海运联动：未填船名不同步（航运信息未完整）', async () => {
  mockHZDB.reset();
  const { order } = await submitChain({ vessel: '' });
  assert.equal(oceanVoyages().filter(v => v.flow_ref === order.id).length, 0);
});

test('海运联动：货量为 0 不同步（单位换算非法不落库）', async () => {
  mockHZDB.reset();
  // tonnage=0 属 E3 非法值，validateForm 会拦截（另测）；此处直接构造落库验证同步口径
  const order = D.buildOrder({
    mine: '力拓', cargoName: 'PB粉', cargoQuality: '品位 62%', tonnage: '0',
    price: '800', port: '黄骅港', wharfs: [], vessel: '远盛海 008',
    destination: { station: '武安站', yard: '河北陆港保税物流中心（保税堆场）', steel: '' },
    vesselInfo: { company: '中远海运' },
    plans: { triggered: false, missing: [], plans: [] },
  }, SUBJECT_OK);
  assert.equal(D.validateTonnage('0'), D.MSG.tonnageInvalid); // E3 拦截口径
  order.id = data.genOrderId();
  order.status = 'port';
  order.createdAt = new Date().toISOString();
  await data.saveOrder(order);
  assert.equal(order.cargoTotal, 0);
  assert.equal(oceanVoyages().filter(v => v.flow_ref === order.id).length, 0);
});

test('海运联动：重复保存幂等更新（E8 防重口径，航次不重复生成）', async () => {
  mockHZDB.reset();
  const { order } = await submitChain();
  // 模拟再次保存（如回到上一步修改后重新提交）
  order.vesselInfo.company = '招商轮船';
  await data.saveOrder(order);
  const voyages = oceanVoyages().filter(v => v.flow_ref === order.id);
  assert.equal(voyages.length, 1);
  assert.equal(voyages[0].vessel_info.company, '招商轮船'); // vessel_info 随单更新
  assert.equal(data.listOrders().filter(o => o.id === order.id).length, 1); // 订单 upsert 不重复
  assert.equal(data.listCapacities(order.id).length, 1); // 运力整体替换不重复（仅勾选通道）
});

/* ==================== 3. 台账握手与状态机（FR-03 / F6②） ==================== */

test('台账握手：saveOrder 触发 syncFlowOrder 调用（状态过滤由 business-data 承担）', async () => {
  mockHZDB.reset();
  ledgerCalls.length = 0;
  const { order } = await submitChain();
  const hit = ledgerCalls.find(c => c && c.id === order.id);
  assert.ok(hit, '台账联动已接收流程订单');
  assert.equal(hit.status, 'port');
});

test('状态机：待港口 → 待运力合法，回退非法', async () => {
  mockHZDB.reset();
  const { order } = await submitChain();
  assert.equal(await data.transitionStatus(order.id, 'capacity', '销售', 'sales'), true);
  assert.equal(data.getOrder(order.id).status, 'capacity');
  assert.equal(await data.transitionStatus(order.id, 'draft', '销售', 'sales'), false, '不允许回退');
  assert.equal(data.getOrder(order.id).status, 'capacity');
});

test('状态机：admin 可跳步至待确认（后续台账同步点）', async () => {
  mockHZDB.reset();
  const { order } = await submitChain();
  assert.equal(await data.transitionStatus(order.id, 'pending_confirm', '管理员', 'admin'), true);
  assert.equal(data.getOrder(order.id).status, 'pending_confirm');
  assert.equal(D.isLedgerSynced('pending_confirm'), true);
});

/* ==================== 4. 订单编号与删除级联 ==================== */

test('订单编号：HZyyyyMMddNNNN 当日流水递增', async () => {
  mockHZDB.reset();
  const a = data.genOrderId();
  assert.match(a, /^HZ\d{8}\d{4}$/);
  // genOrderId 只读不写：落一条订单后再取号应递增
  await data.saveOrder({ id: a, status: 'draft', createdAt: new Date().toISOString() });
  const b = data.genOrderId();
  assert.equal(Number(b.slice(-4)), Number(a.slice(-4)) + 1);
});

test('删除订单：级联清空订单/港口/运力/航次并联动台账（R1/FR-03）', async () => {
  mockHZDB.reset();
  const { order } = await submitChain();
  ledgerCalls.length = 0;
  assert.equal(await data.deleteOrder(order.id), true);
  assert.equal(data.getOrder(order.id), undefined);
  assert.equal(data.getPort(order.id), undefined);
  assert.equal(data.listCapacities(order.id).length, 0);
  assert.equal(oceanVoyages().filter(v => v.flow_ref === order.id).length, 0);
  assert.ok(ledgerCalls.some(c => c && c.__removed === order.id), '台账联动收到删除通知');
});

/* ==================== 5. E9 保存失败透传（页面保留表单重试） ==================== */

test('E9：写库失败 saveOrder 透传 false（页面保持表单现场重试，不静默丢单）', async () => {
  mockHZDB.reset();
  // 模拟写库失败：HZDB 已 toast，put 返回 false（原 localStorage 配额异常改为契约失败透传）
  const originalPut = mockHZDB.put;
  mockHZDB.put = async () => false;
  try {
    const order = D.buildOrder({
      mine: '力拓', cargoName: 'PB粉', cargoQuality: '品位 62%', tonnage: '70000',
      price: '800', port: '黄骅港', wharfs: [], vessel: '',
      destination: { station: '武安站', yard: '河北陆港保税物流中心（保税堆场）', steel: '' },
      vesselInfo: null, plans: { triggered: false, missing: [], plans: [] },
    }, SUBJECT_OK);
    order.id = data.genOrderId();
    order.status = 'port';
    assert.equal(await data.saveOrder(order), false, '失败透传 false');
    assert.equal(data.getOrder(order.id), undefined, '失败订单不得残留在缓存中');
    assert.equal(data.listOrders().length, 0, '订单列表为空');
    // 订单对象仍在调用方手里：页面据此保持表单现场供重试
    assert.equal(order.status, 'port');
  } finally {
    mockHZDB.put = originalPut;
  }
});

/* ==================== 6. o5 静态接线契约（默认首屏 / 导航 / 入口） ==================== */

const ROOT = path.join(__dirname, '..');
function read(f) { return fs.readFileSync(path.join(ROOT, f), 'utf8'); }

test('接线：server.js 根路径默认重写至新建订单页（PRD F1 登录即建单）', () => {
  const src = read('server.js');
  assert.ok(src.indexOf("'/business/flow/order-new.html'") >= 0, 'server.js 需含 order-new.html 重写');
  assert.ok(src.indexOf("tries.push('/index.html')") >= 0, '原首页保留可达');
});

test('接线：导航与路由注册「订单管理」一级菜单', () => {
  assert.ok(read('common/navbar.html').indexOf('data-path="订单管理"') >= 0, 'navbar.html 需含订单管理一级项');
  assert.ok(read('common/fetch.js').indexOf("'/business/flow/order-new.html'") >= 0, 'fetch.js NAV_ROUTES 需注册路由');
});

test('接线：业务总览退役，入口链路改由订单管理/订单台账承接（PRD-业务总览整合）', () => {
  // 1. 页面与专属脚本已退役
  assert.ok(!fs.existsSync(path.join(ROOT, 'business/business.html')), 'business.html 已删除');
  assert.ok(!fs.existsSync(path.join(ROOT, 'business/flow/overview.js')), 'overview.js 已删除');
  // 2. 菜单与路由不再含业务总览
  assert.ok(read('common/navbar.html').indexOf('业务管理 / 业务总览') < 0, 'navbar.html 不再含业务总览子项');
  assert.ok(read('common/fetch.js').indexOf('business.html') < 0, 'fetch.js 路由表不再含 business.html');
  // 3. 旧地址重定向至订单台账（server.js 302）
  const srv = read('server.js');
  assert.ok(srv.indexOf('/business/business.html') >= 0 && srv.indexOf('/business/orders.html') >= 0,
    'server.js 含旧地址重定向至订单台账');
  // 4. 流程页返回触点全部落至订单台账（order-form 已降级为重定向壳，不含返回链接）
  ['order-new.html', 'order-plan.html', 'order-port.html', 'order-capacity.html', 'order-detail.html']
    .forEach(f => {
      const h = read('business/flow/' + f);
      assert.ok(h.indexOf('href="../orders.html"') >= 0, f + ' 返回链接指向订单台账');
      assert.ok(h.indexOf('business.html') < 0, f + ' 无 business.html 残留');
    });
  const dj = read('business/flow/order-detail.js');
  assert.ok(dj.indexOf("location.href = '../orders.html'") >= 0, '删除订单后落至订单台账');
  // 5. 流程页导航高亮「订单管理」一级菜单
  ['order-port.js', 'order-capacity.js', 'order-plan.js', 'order-detail.js']
    .forEach(f => {
      const s = read('business/flow/' + f);
      assert.ok(s.indexOf("NAV_PATH = '订单管理'") >= 0, f + ' 高亮订单管理');
      assert.ok(s.indexOf('业务管理 / 业务总览') < 0, f + ' 无业务总览高亮残留');
    });
  // 6. 录入页编辑实现迁移至 order-new?id=（?id= 编辑态）；order-form 保留为
  //    团队新版基座（PR#33）的完整遗留编辑页，两套编辑路径并存不冲突
  assert.ok(read('business/flow/order-form.html').indexOf('order-form.js') >= 0,
    'order-form.html 保留完整遗留编辑页（团队新版基座）');
  assert.ok(fs.existsSync(path.join(ROOT, 'business/flow/order-form.js')), 'order-form.js 保留');
});

test('接线：完成方案弹窗与订单详情页提供第四环节「运输方案」入口', () => {
  // 1. 完成弹窗：含「继续运输方案」主按钮与「进入订单详情」次级入口
  const cap = read('business/flow/order-capacity.html');
  assert.ok(cap.indexOf('id="btn-goto-plan"') >= 0, '完成弹窗需含继续运输方案入口');
  assert.ok(cap.indexOf('id="btn-goto-detail"') >= 0, '完成弹窗需含进入订单详情入口');
  assert.ok(cap.indexOf('>继续运输方案<') >= 0, '弹窗主按钮文案为继续运输方案');
  // 2. order-capacity.js：弹窗入口 href 装配（带订单 id）
  const capJs = read('business/flow/order-capacity.js');
  assert.ok(capJs.indexOf("btnGotoPlan: $('btn-goto-plan')") >= 0, 'els 需映射 btn-goto-plan');
  assert.ok(capJs.indexOf("btnGotoDetail: $('btn-goto-detail')") >= 0, 'els 需映射 btn-goto-detail');
  assert.ok(capJs.indexOf("els.btnGotoPlan.href = 'order-plan.html?id='") >= 0, '弹窗运输方案链接需装配');
  assert.ok(capJs.indexOf("els.btnGotoDetail.href = 'order-detail.html?id='") >= 0, '弹窗订单详情链接需装配');
  // 3. 订单详情页：页头「运输方案」入口 + href 装配（台账→流程详情→详情→运输方案 链路承接）
  const det = read('business/flow/order-detail.html');
  assert.ok(det.indexOf('id="btn-goto-plan"') >= 0, '订单详情页头需含运输方案入口');
  const detJs = read('business/flow/order-detail.js');
  assert.ok(detJs.indexOf("btnGotoPlan: $('btn-goto-plan')") >= 0, 'els 需映射 btn-goto-plan');
  assert.ok(detJs.indexOf("els.btnGotoPlan.href = 'order-plan.html?id='") >= 0, '详情页运输方案链接需装配');
  // 4. 运输方案页自身可达性：步骤条第 3 步回退链接保留（运输方案 → 运力方案 可回溯）
  const plan = read('business/flow/order-plan.html');
  assert.ok(plan.indexOf('id="step-back-capacity"') >= 0, '运输方案页需保留运力方案回退入口');
});

test('接线：新建订单页脚本装配顺序完整（根绝对路径，默认首屏 / 与深层 URL 均可用）', () => {
  const html = read('business/flow/order-new.html');
  ['/common/fetch.js', '/common/hz-api.js', '/common/hz-db.js', '/common/hz-data.js', '/common/units.js',
   '/business/flow/flow-data.js', '/business/flow/order-new-data.js',
   '/business/business-data.js', '/customers/data.js', '/business/flow/order-new.js']
    .forEach(s => assert.ok(html.indexOf(s) >= 0, '缺少脚本引用：' + s));
  // 页面样式同为根绝对路径（相对路径在根 URL 服务时会导致 404）
  assert.ok(html.indexOf('/business/flow/order-new.css') >= 0, '页面样式引用');
  assert.ok(html.indexOf('href="flow.css"') < 0 && html.indexOf('src="flow-data.js"') < 0,
    '不得残留相对路径资源引用');
  // flow.css 必须以 <link rel="stylesheet"> 引入且不得以 <script> 引入（CSS 当 JS 加载时样式整体失效，
  // 表现为折叠区箭头 SVG 失去 14px 约束撑成巨大方块，2026-12-16 渲染异常回归点）
  assert.ok(/<link[^>]+flow\.css/.test(html), 'flow.css 须以 link rel=stylesheet 引入');
  assert.ok(!/<script[^>]+flow\.css/.test(html), 'flow.css 不得以 script 引入');
});
