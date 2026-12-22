/* ============================================================
   订单四环节修复 · 守卫与状态机测试（v1.7 F1/F2/F4/F8）
   ------------------------------------------------------------
   运行：node --test tests/order-guard.test.js
   覆盖：F4 分配闸门（validateCapacityAllocation / validatePlanBatches
         纯函数：足额/不足/超额/零价/容差边界）、
         F1 transitionStatus 线性流转（校验 + 操作日志 + 越级拒绝）、
         F8 patchOrder 局部补丁（读改写 + 不触发台账）、
         F2 B1 建单预写收敛（静态契约）、
         F4 ④拆分保存/确认（静态契约）、
         F3/F8 守卫条与失效传播接线（静态契约）。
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
// put 全量替换（深拷贝模拟持久化往返）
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
const ledgerCalls = [];   // 记录台账联动调用（验证 patchOrder 不触发、pending_confirm 触发）

global.window = {
  HZDB: mockHZDB,
  HZUnits: {
    normalizeTo: (v) => {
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

/* ---------- 夹具 ---------- */

function baseOrder() {
  return {
    id: 'HZ20261216001',
    status: 'port',
    cargoTotal: 1000,
    destPort: '黄骅港',
    destination: { station: '', yard: '', steel: '邯郸钢铁集团' },
    createdAt: '2026-12-16T09:00:00.000Z',
  };
}

async function seedOrder(order) {
  await mockHZDB.put('flowOrders', [order]);
}

// 运力行夹具（③页 allRows 产出口径：plannedQty / price 数字）
function capRow(qty, price) {
  return { plannedQty: qty, price: price };
}

/* ==================== F4：③分配闸门 validateCapacityAllocation ==================== */

test('F4 ③闸门：足额分配 + 有效单价 → 通过', () => {
  const r = data.validateCapacityAllocation([capRow(600, 30), capRow(400, 25)], 1000);
  assert.equal(r.ok, true);
  assert.equal(r.reason, '');
});

test('F4 ③闸门：未分配任何数量 → 阻断', () => {
  const r = data.validateCapacityAllocation([capRow(0, 30), capRow(0, 0)], 1000);
  assert.equal(r.ok, false);
  assert.match(r.reason, /尚未分配/);
});

test('F4 ③闸门：不足额（Σ<货量）→ 阻断', () => {
  const r = data.validateCapacityAllocation([capRow(600, 30), capRow(399, 25)], 1000);
  assert.equal(r.ok, false);
  assert.match(r.reason, /不一致/);
});

test('F4 ③闸门：超额（Σ>货量）→ 阻断', () => {
  const r = data.validateCapacityAllocation([capRow(600, 30), capRow(401, 25)], 1000);
  assert.equal(r.ok, false);
  assert.match(r.reason, /不一致/);
});

test('F4 ③闸门：足额但全零单价 → 阻断', () => {
  const r = data.validateCapacityAllocation([capRow(600, 0), capRow(400, 0)], 1000);
  assert.equal(r.ok, false);
  assert.match(r.reason, /单价/);
});

test('F4 ③闸门：容差边界——差 0.01 通过 / 差 0.02 阻断', () => {
  assert.equal(data.validateCapacityAllocation([capRow(999.99, 30)], 1000).ok, true);
  assert.equal(data.validateCapacityAllocation([capRow(999.98, 30)], 1000).ok, false);
});

test('F4 ③闸门：非数组/异常输入安全返回阻断', () => {
  assert.equal(data.validateCapacityAllocation(null, 1000).ok, false);
  assert.equal(data.validateCapacityAllocation(undefined, 1000).ok, false);
});

/* ==================== F4：④确认闸门 validatePlanBatches ==================== */

test('F4 ④闸门：空批次 → 阻断', () => {
  const r = data.validatePlanBatches([], 1000);
  assert.equal(r.ok, false);
  assert.match(r.reason, /尚未编制/);
});

test('F4 ④闸门：不足额批次 → 阻断', () => {
  const r = data.validatePlanBatches([{ qty: 400 }, { qty: 599 }], 1000);
  assert.equal(r.ok, false);
  assert.match(r.reason, /不一致/);
});

test('F4 ④闸门：足额批次 → 通过', () => {
  const r = data.validatePlanBatches([{ qty: 400 }, { qty: 600 }], 1000);
  assert.equal(r.ok, true);
});

test('F4 ④闸门：容差边界——差 0.01 通过 / 差 0.02 阻断', () => {
  assert.equal(data.validatePlanBatches([{ qty: 999.99 }], 1000).ok, true);
  assert.equal(data.validatePlanBatches([{ qty: 999.98 }], 1000).ok, false);
});

test('F4 ④闸门：存在 0 吨批次 → 阻断（闸门增强 P8）', () => {
  const r = data.validatePlanBatches([{ batchNo: 1, qty: 1000 }, { batchNo: 2, qty: 0 }], 1000);
  assert.equal(r.ok, false);
  assert.match(r.reason, /运量为 0/);
});

// ④闸门一致性（批次-运力逐通道核对，P7）：运力行夹具补 id / channelType / plannedQty
function capRowFull(id, channelType, plannedQty, price) {
  return { id: id, channelType: channelType, plannedQty: plannedQty, price: price };
}

test('F4 ④闸门：批次按 capacityId 与运力逐通道一致 → 通过', () => {
  const caps = [capRowFull('C1', 'rail_direct', 600, 30), capRowFull('C2', 'road', 400, 25)];
  const batches = [
    { batchNo: 1, qty: 600, capacityId: 'C1', channelType: 'rail_direct' },
    { batchNo: 2, qty: 400, capacityId: 'C2', channelType: 'road' },
  ];
  const r = data.validatePlanBatches(batches, 1000, caps);
  assert.equal(r.ok, true);
});

test('F4 ④闸门：批次分布与运力计划不一致（改挂通道）→ 阻断', () => {
  const caps = [capRowFull('C1', 'rail_direct', 600, 30), capRowFull('C2', 'road', 400, 25)];
  const batches = [
    { batchNo: 1, qty: 1000, capacityId: 'C2', channelType: 'road' },
  ];
  const r = data.validatePlanBatches(batches, 1000, caps);
  assert.equal(r.ok, false);
  assert.match(r.reason, /不一致|未编制对应批次/);
});

test('F4 ④闸门：批次引用已失效运力行 → 阻断（运力已变更）', () => {
  const caps = [capRowFull('C1', 'rail_direct', 1000, 30)];
  const batches = [{ batchNo: 1, qty: 1000, capacityId: 'C_GONE', channelType: 'rail_direct' }];
  const r = data.validatePlanBatches(batches, 1000, caps);
  assert.equal(r.ok, false);
  assert.match(r.reason, /运力已变更/);
});

test('F4 ④闸门：运力计划未被批次覆盖 → 阻断', () => {
  const caps = [capRowFull('C1', 'rail_direct', 600, 30), capRowFull('C2', 'road', 400, 25)];
  const batches = [{ batchNo: 1, qty: 1000, capacityId: 'C1', channelType: 'rail_direct' }];
  const r = data.validatePlanBatches(batches, 1000, caps);
  assert.equal(r.ok, false);
  assert.match(r.reason, /未编制对应批次/);
});

test('F4 ④闸门：旧数据（无 capacityId）按 channelType 聚合一致 → 通过', () => {
  const caps = [capRowFull('C1', 'rail_transit', 600, 30), capRowFull('C2', 'rail_transit', 400, 28)];
  const batches = [{ batchNo: 1, qty: 1000, channelType: 'rail_transit' }];   // 无 capacityId
  const r = data.validatePlanBatches(batches, 1000, caps);
  assert.equal(r.ok, true);
});

/* ==================== 运力分配比例（生成运力行统一规则） ==================== */

test('比例分配：占比合计≠100 → 阻断并提示', () => {
  const rows = [capRowFull('C1', 'rail_direct', 0, 30)];
  const r = data.distributeCapacityByRatio(rows, { rail_direct: 90, rail_transit: 0, road: 0 }, 1000);
  assert.equal(r.ok, false);
  assert.match(r.reason, /合计为 90%.*等于 100%/);
});

test('比例分配：占比越界（>100 / 负数）→ 阻断', () => {
  const rows = [capRowFull('C1', 'road', 0, 25)];
  assert.equal(data.distributeCapacityByRatio(rows, { rail_direct: 101, rail_transit: 0, road: 0 }, 1000).ok, false);
  assert.equal(data.distributeCapacityByRatio(rows, { rail_direct: -1, rail_transit: 101, road: 0 }, 1000).ok, false);
});

test('比例分配：订单货量无效 → 阻断', () => {
  const rows = [capRowFull('C1', 'road', 0, 25)];
  const r = data.distributeCapacityByRatio(rows, { rail_direct: 34, rail_transit: 33, road: 33 }, 0);
  assert.equal(r.ok, false);
  assert.match(r.reason, /货量无效/);
});

test('比例分配：三方式单行按占比取量，全局合计=货量', () => {
  const rows = [
    capRowFull('C1', 'rail_direct', 0, 30),
    capRowFull('C2', 'rail_transit', 0, 28),
    capRowFull('C3', 'road', 0, 25),
  ];
  const r = data.distributeCapacityByRatio(rows, { rail_direct: 40, rail_transit: 40, road: 20 }, 10000);
  assert.equal(r.ok, true);
  assert.equal(r.qtyById.C1, 4000);
  assert.equal(r.qtyById.C2, 4000);
  assert.equal(r.qtyById.C3, 2000);
  assert.equal(r.groupQty.rail_direct, 4000);
});

test('比例分配：同型多行均摊且末行吸收余量', () => {
  const rows = [
    capRowFull('C1', 'rail_transit', 0, 28),
    capRowFull('C2', 'rail_transit', 0, 28),
    capRowFull('C3', 'rail_transit', 0, 28),
  ];
  const r = data.distributeCapacityByRatio(rows, { rail_direct: 0, rail_transit: 100, road: 0 }, 1000);
  assert.equal(r.ok, true);
  assert.equal(r.qtyById.C1, 333.33);
  assert.equal(r.qtyById.C2, 333.33);
  assert.equal(r.qtyById.C3, 333.34);
});

test('比例分配：1 位小数货量下全局合计误差可忽略', () => {
  const rows = [
    capRowFull('C1', 'rail_direct', 0, 30),
    capRowFull('C2', 'rail_transit', 0, 28),
    capRowFull('C3', 'road', 0, 25),
  ];
  const r = data.distributeCapacityByRatio(rows, { rail_direct: 34, rail_transit: 33, road: 33 }, 10000.5);
  assert.equal(r.ok, true);
  const sum = r.qtyById.C1 + r.qtyById.C2 + r.qtyById.C3;
  assert.ok(Math.abs(sum - 10000.5) < 0.001);
});

test('比例分配：历史通道类型（rail_caozhuang）归入公铁联运组', () => {
  const rows = [capRowFull('C1', 'rail_caozhuang', 0, 28)];
  const r = data.distributeCapacityByRatio(rows, { rail_direct: 0, rail_transit: 100, road: 0 }, 800);
  assert.equal(r.ok, true);
  assert.equal(r.qtyById.C1, 800);
});

test('比例分配：占比 0% 方式的既有运力行清零', () => {
  const rows = [
    capRowFull('C1', 'road', 5000, 25),
    capRowFull('C2', 'rail_direct', 5000, 30),
  ];
  const r = data.distributeCapacityByRatio(rows, { rail_direct: 100, rail_transit: 0, road: 0 }, 10000);
  assert.equal(r.ok, true);
  assert.equal(r.qtyById.C1, 0);
  assert.equal(r.qtyById.C2, 10000);
});

test('比例分配：未知通道类型 → 阻断（可扩展性护栏）', () => {
  const rows = [capRowFull('C1', 'air', 0, 10)];
  const r = data.distributeCapacityByRatio(rows, { rail_direct: 34, rail_transit: 33, road: 33 }, 1000);
  assert.equal(r.ok, false);
  assert.match(r.reason, /未纳入占比配置/);
});

test('比例分配：缺少 id 的运力行 → 阻断', () => {
  const rows = [{ channelType: 'road', plannedQty: 0 }];
  const r = data.distributeCapacityByRatio(rows, { rail_direct: 34, rail_transit: 33, road: 33 }, 1000);
  assert.equal(r.ok, false);
  assert.match(r.reason, /缺少 id/);
});

test('比例分配：默认比例常量三方式均分且合计恰为 100', () => {
  const cfg = data.CAPACITY_RATIO_DEFAULT;
  assert.equal(data.RATIO_KEYS.reduce((s, k) => s + cfg[k], 0), 100);
  assert.equal(cfg.rail_direct, 34);
  assert.equal(cfg.rail_transit, 33);
  assert.equal(cfg.road, 33);
});

/* ==================== F1：transitionStatus 线性流转 ==================== */

test('F1 线性链 port→capacity→plan→pending_confirm（非 admin）+ 操作日志', async () => {
  mockHZDB.reset();
  ledgerCalls.length = 0;
  const order = baseOrder();
  await seedOrder(order);

  assert.equal(await data.transitionStatus(order.id, 'capacity', '测试员', 'port', ''), true);
  assert.equal(await data.transitionStatus(order.id, 'plan', '测试员', 'capacity', ''), true);
  assert.equal(await data.transitionStatus(order.id, 'pending_confirm', '测试员', 'transport', ''), true);

  const rec = mockHZDB.get('flowOrders')[0];
  assert.equal(rec.status, 'pending_confirm');
  assert.ok(rec.updatedAt);

  // 操作日志：每次流转各一条「状态变更」日志
  const logs = mockHZDB.get('flowLogs') || [];
  const statusLogs = logs.filter(l => l.orderId === order.id && String(l.action || '').indexOf('状态变更') >= 0);
  assert.equal(statusLogs.length, 3);
});

test('F1 越级流转被拒：port → plan 不放行、状态不变', async () => {
  mockHZDB.reset();
  const order = baseOrder(); // status: port
  await seedOrder(order);

  const r = await data.transitionStatus(order.id, 'plan', '测试员', 'port', '');
  assert.equal(r, false);
  assert.equal(mockHZDB.get('flowOrders')[0].status, 'port');
});

test('F1 边界：admin 角色跳过状态校验（详情页既有路径）', async () => {
  mockHZDB.reset();
  const order = baseOrder(); // status: port
  await seedOrder(order);

  assert.equal(await data.transitionStatus(order.id, 'confirmed', '管理员', 'admin', ''), true);
  assert.equal(mockHZDB.get('flowOrders')[0].status, 'confirmed');
});

test('边界：重复保存幂等（两次 saveOrder 状态与数据稳定）', async () => {
  mockHZDB.reset();
  const order = baseOrder();
  await seedOrder(order);

  const rec1 = data.getOrder(order.id);
  assert.equal(await data.saveOrder(rec1), true);
  const rec2 = data.getOrder(order.id);
  assert.equal(await data.saveOrder(rec2), true);

  const after = mockHZDB.get('flowOrders')[0];
  assert.equal(after.id, order.id);
  assert.equal(after.status, 'port');
  assert.equal(after.cargoTotal, 1000);
});

test('F1 台账握手：transitionStatus 本身不写台账；订单全量保存时按同步点握手', async () => {
  mockHZDB.reset();
  ledgerCalls.length = 0;
  const order = baseOrder();
  order.status = 'plan';
  await seedOrder(order);

  // 状态流转（复制写回）不触发台账同步
  await data.transitionStatus(order.id, 'pending_confirm', '测试员', 'transport', '');
  assert.equal(ledgerCalls.length, 0);

  // 后续订单全量保存（upsertOrder，如详情页编辑/状态推进）触发台账握手
  const rec = data.getOrder(order.id);
  await data.saveOrder(rec);
  assert.equal(ledgerCalls.length, 1);
  assert.equal(ledgerCalls[0].id, order.id);
});

/* ==================== F8：patchOrder 局部补丁 ==================== */

test('F8 patchOrder：读改写目标字段 + updatedAt，不改变状态、不触发台账', async () => {
  mockHZDB.reset();
  ledgerCalls.length = 0;
  const order = baseOrder();
  order.status = 'capacity'; // 已进入③
  await seedOrder(order);

  const ok = await data.patchOrder(order.id, {
    staleDownstream: { at: '2026-12-16T10:00:00.000Z', fields: ['吨数'] },
  });
  assert.equal(ok, true);

  const rec = mockHZDB.get('flowOrders')[0];
  assert.equal(rec.status, 'capacity');                    // 状态不受补丁影响
  assert.deepEqual(rec.staleDownstream.fields, ['吨数']);   // 补丁字段写入
  assert.ok(rec.updatedAt);                                 // 更新时间刷新
  assert.equal(ledgerCalls.length, 0);                      // 不触发台账同步
});

test('F8 patchOrder：订单不存在返回 false', async () => {
  mockHZDB.reset();
  assert.equal(await data.patchOrder('HZ_NOT_EXIST', { foo: 1 }), false);
});

/* ==================== 静态契约（o5 风格：源码接线断言） ==================== */

const SRC_DIR = path.join(__dirname, '../business/flow');

test('F2 B1 建单预写收敛：order-new.js 不再引用预填落库函数（静态契约）', () => {
  const src = fs.readFileSync(path.join(SRC_DIR, 'order-new.js'), 'utf8');
  assert.ok(src.indexOf('buildPortPrefill') === -1, 'order-new.js 仍引用 buildPortPrefill');
  assert.ok(src.indexOf('buildCapacityFromChannels') === -1, 'order-new.js 仍引用 buildCapacityFromChannels');
  // 数据层函数本身保留（order-new-data.js 供测试与②③导入机制使用）
  const srcOND = fs.readFileSync(path.join(SRC_DIR, 'order-new-data.js'), 'utf8');
  assert.ok(srcOND.indexOf('buildPortPrefill') !== -1, 'order-new-data.js 缺 buildPortPrefill');
  assert.ok(srcOND.indexOf('buildCapacityFromChannels') !== -1, 'order-new-data.js 缺 buildCapacityFromChannels');
});

test('F4 ④拆分保存/确认：confirmPlan 存在、保存不再直写 pending_confirm（静态契约）', () => {
  const srcPlan = fs.readFileSync(path.join(SRC_DIR, 'order-plan.js'), 'utf8');
  assert.ok(srcPlan.includes('async function confirmPlan'), 'order-plan.js 缺 confirmPlan');
  assert.ok(srcPlan.includes('validatePlanBatches'), 'order-plan.js 确认未接批次闸门');
  assert.ok(srcPlan.indexOf("updateOrderStatus(id, 'pending_confirm')") === -1,
    'order-plan.js 保存仍直写 pending_confirm');
  assert.ok(srcPlan.includes("transitionStatus(id, 'pending_confirm'"),
    'order-plan.js 确认未走 transitionStatus');

  const srcCap = fs.readFileSync(path.join(SRC_DIR, 'order-capacity.js'), 'utf8');
  assert.ok(srcCap.includes('validateCapacityAllocation'), '③完成未接分配闸门');
  assert.ok(srcCap.includes("transitionStatus(id, 'plan'"), '③完成未推进至 plan');
  assert.ok(srcCap.indexOf("updateOrderStatus(id, 'pending_confirm')") === -1,
    '③完成仍直写 pending_confirm');
});

test('F3/F8 守卫条与失效传播接线（静态契约）', () => {
  // 三个环节 HTML 均含守卫条容器
  ['order-port.html', 'order-capacity.html', 'order-plan.html'].forEach(f => {
    const html = fs.readFileSync(path.join(SRC_DIR, f), 'utf8');
    assert.ok(html.includes('id="guard-bar"'), f + ' 缺 guard-bar 容器');
  });
  // ③④ 接失效提示与确认回执（staleAck）
  const srcCap = fs.readFileSync(path.join(SRC_DIR, 'order-capacity.js'), 'utf8');
  const srcPlan = fs.readFileSync(path.join(SRC_DIR, 'order-plan.js'), 'utf8');
  assert.ok(srcCap.includes('staleDownstream') && srcCap.includes('staleAck'),
    'order-capacity.js 缺失效传播接线');
  assert.ok(srcPlan.includes('staleDownstream') && srcPlan.includes('staleAck'),
    'order-plan.js 缺失效传播接线');
  // ①编辑保存含下游字段 diff
  const srcNew = fs.readFileSync(path.join(SRC_DIR, 'order-new.js'), 'utf8');
  assert.ok(srcNew.includes('diffDownstreamFields') && srcNew.includes('staleDownstream'),
    'order-new.js 缺下游失效标记');
  // F9 成本口径说明
  assert.ok(srcPlan.includes('全链路成本最优以订单录入页智能方案为准'), '④缺成本口径说明');
});
