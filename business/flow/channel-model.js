/* ============================================================
   订单管理模块 · 通道模型底座（Channel Model）
   ------------------------------------------------------------
   定位：通道「组成结构 / 层级要素 / 计价维度 / 定价规则 / 能力边界」
        的单一权威定义。所有通道拼装、计价、运量派生与时效计算
        统一引用本模块，避免常量与规则在多处漂移。

   使用方：
   - channel-optimizer.js  （通道拼装 + 全链路计价 + 成本排序）
   - order-new-data.js     （建单预填、运量口径）
   - order-capacity.js     （运力行、时效、能力边界）
   依赖：无（纯常量与纯函数，UMD 双端：Node 单测 / 浏览器全局 HZChannelModel）

   设计约束：
   - 本模块只描述「模型与规则」，不读数据、不碰 DOM；
   - 规则变化只改这里，下游行为随之统一。
   ============================================================ */

'use strict';

(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.HZChannelModel = factory();
}(typeof self !== 'undefined' ? self : this, function () {

  var VERSION = '1.0.0';

  /* ==================== 一、层级要素（Leg）==================== */

  /**
   * 通道由有序的「层级要素」串成，每个要素声明其计价口径与单位：
   *   role   : 要素角色（节点 / 干线 / 中转服务 / 短驳 / 末端）
   *   label  : 展示名
   *   priced : 是否参与全链路计价
   *   basis  : 计价基准（价税口径 + 取价优先级）
   *   unit   : 计价单位
   */
  var LEG_TYPES = {
    port_node: {
      role: 'node', label: '港口节点', priced: false, unit: '—',
      basis: '节点身份（港口），不单独计价；其综合报价仅作分项缺失时的回退口径',
    },
    rail_trunk: {
      role: 'trunk', label: '铁路干线', priced: true, unit: '元/吨',
      basis: '取价优先级：供应商包干价 > 火运价格指数（同日取最新）；含税口径',
    },
    rail_service: {
      role: 'service', label: '铁路服务费', priced: true, unit: '元/吨',
      basis: '综合服务费 / 到站装卸费等条款逐项累加（含税）',
    },
    road_trunk: {
      role: 'trunk', label: '公路干线', priced: true, unit: '元/吨',
      basis: '汽运价格指数（同日取最新）× 1.09（不含税 → 含税）',
    },
    transfer_node: {
      role: 'node', label: '中转节点', priced: false, unit: '—',
      basis: '公铁联运换装节点（转运站），不单独计价；其服务费已并入 rail_service',
    },
    short_haul: {
      role: 'trunk', label: '公路短驳', priced: true, unit: '元/吨',
      basis: '汽运价格指数（中转站 → 目的地）× 1.09；未收录则该段缺失',
    },
    storage_node: {
      role: 'node', label: '仓储节点', priced: false, unit: '—',
      basis: '堆场/仓储归属节点；仓储费率暂未建模，仅作节点提示，不参与计价',
    },
    end_node: {
      role: 'node', label: '末端节点', priced: false, unit: '—',
      basis: '钢厂（优先）/ 堆场（兜底）；费用已含于前序干线，不再单独计价',
    },
  };

  /* ==================== 二、通道组成结构（Channel）==================== */

  /**
   * 三种运输通道，chain 为有序层级要素链（构成结构）：
   *   channelType : 与 flow-data CHANNEL_META 对齐的通道类型（下游直取，无需映射）
   *   needsTransfer : 是否需要中转节点
   */
  var CHANNELS = {
    road_direct: {
      mode: 'road_direct', channelType: 'road', label: '汽运直达', needsTransfer: false,
      chain: ['port_node', 'road_trunk', 'end_node'],
      summary: '港口 → 公路干线 → 末端节点',
    },
    rail_direct: {
      mode: 'rail_direct', channelType: 'rail_direct', label: '铁路直达', needsTransfer: false,
      chain: ['port_node', 'rail_trunk', 'rail_service', 'end_node'],
      summary: '港口 → 铁路干线（含服务费）→ 末端节点',
    },
    rail_transit: {
      mode: 'rail_transit', channelType: 'rail_transit', label: '公铁联运', needsTransfer: true,
      chain: ['port_node', 'rail_trunk', 'rail_service', 'transfer_node', 'short_haul', 'end_node'],
      summary: '港口 → 铁路干线 → 中转节点 → 公路短驳 → 末端节点',
    },
  };

  // 转运节点默认枚举（调用方可注入 flow-data.TRANSFER_OPTIONS 覆盖）
  var TRANSFER_NODES = ['曹庄镇站', '邢台南站'];

  /** 通道定义（未知模式回退到铁路直达骨架，保证不抛错） */
  function channelOf(mode) {
    return CHANNELS[mode] || CHANNELS.rail_direct;
  }
  /** 通道类型（flow-data 口径） */
  function channelTypeOf(mode) {
    return channelOf(mode).channelType;
  }
  /** 通道层级要素链 */
  function chainOf(mode) {
    return channelOf(mode).chain.slice();
  }

  /* ==================== 三、计价维度与定价规则 ==================== */

  var PRICING = {
    currency: 'CNY',
    unit: '元/吨',
    // 汽运指数为不含税口径，含税换算系数（与价格指数模块约定一致）
    taxRate: 1.09,
    roundingDecimals: 2,

    // 价税口径（按数据源）
    basis: {
      truckPriceIndex: '不含税（×1.09 折含税）',
      railPriceIndex: '含税市场价',
      railSupplier: '含税（供应商报价/包干价）',
      portChannel: '含税综合报价',
    },

    // 取价优先级（自上而下，先命中先用；同一优先级取数据日期最新）
    priority: [
      '铁路干线运费：供应商包干价 → 火运价格指数（最新日期）',
      '铁路服务费：综合服务费 + 装卸费等条款逐项累加',
      '公路段运费：汽运价格指数（最新日期）× 1.09',
      '分项缺失回退：港口通道综合报价（按通道名称匹配，含税）',
    ],

    // 缺失策略：任一计价要素缺失即不得以部分价充当总价
    missingPolicy: {
      rule: 'any-leg-missing → totalCost = null',
      fallback: '若无分项全价，则尝试港口通道综合报价；仍无则标注缺项',
      partialPricing: false,
    },

    // 排序规则（替代人工逐通道比价）
    sorting: 'totalCost 升序 → 无价置尾 → 同价「精确计价」优先 → 路径字典序兜底',
  };

  /** 数值取整到计价格数（默认 2 位） */
  function round2(v) {
    var d = Math.pow(10, PRICING.roundingDecimals);
    return Math.round((Number(v) || 0) * d) / d;
  }

  /* ==================== 四、能力边界与量化标准 ==================== */

  var CAPABILITY = {
    // 运力基准（与订单环节 CL-1/CL-2/CL-4 口径一致）
    roadTonsPerDay: 2500,   // 公路：每日可发运吨数
    railTonsPerTrain: 3500, // 铁路：每列载重吨数
    roadTonsPerTruck: 33,   // 末段公路短驳：每车载重吨数

    // 运量派生单位
    unit: { road: '天', rail: '列', shortHaul: '车' },

    // 时效口径：⌈计划运量 ÷ 运力基准⌉，最小 1 天；运力为 0 时不可估算（返回 0）
    leadTimeRule: 'ceil(plannedQty / capacity)，capacity>0 时最小 1，否则 0',

    // 分配边界：已分配量不得超过货物总量
    allocation: {
      rule: 'Σ plannedQty ≤ cargoTotal',
      tolerance: 0,          // 允许差额（吨），0 表示严格
      overStatus: 'over',    // 超分配状态标识
    },

    // 运量派生上限保护（防止异常入参产生 Infinity）
    maxDerivedQty: 1000000,
  };

  /**
   * 运量派生（按通道模式）：
   *   公路直达 → 天数；铁路（直达/联运）→ 列数；联运另计末段短驳车数
   * @returns { qty, unit, road? }
   */
  function deriveQty(mode, tonnage) {
    var t = Number(tonnage) || 0;
    var ch = channelOf(mode);
    var out;
    if (!(t > 0)) {
      out = { qty: 0, unit: ch.channelType === 'road' ? CAPABILITY.unit.road : CAPABILITY.unit.rail };
      return out;
    }
    if (ch.channelType === 'road') {
      out = { qty: Math.ceil(t / CAPABILITY.roadTonsPerDay), unit: CAPABILITY.unit.road };
    } else {
      out = { qty: Math.ceil(t / CAPABILITY.railTonsPerTrain), unit: CAPABILITY.unit.rail };
      if (ch.channelType === 'rail_transit') {
        out.road = {
          qty: Math.ceil(t / CAPABILITY.roadTonsPerTruck),
          unit: CAPABILITY.unit.shortHaul,
        };
      }
    }
    if (out.qty > CAPABILITY.maxDerivedQty) out.qty = CAPABILITY.maxDerivedQty;
    return out;
  }

  /** 运量基准说明文案 */
  function basisText(mode) {
    var ch = channelOf(mode);
    if (ch.channelType === 'road') {
      return '汽运基准 ' + CAPABILITY.roadTonsPerDay + ' 吨/日';
    }
    if (ch.channelType === 'rail_transit') {
      return '铁路基准约 ' + CAPABILITY.railTonsPerTrain + ' 吨/列 · 公路短驳约 '
        + CAPABILITY.roadTonsPerTruck + ' 吨/车';
    }
    return '铁路基准约 ' + CAPABILITY.railTonsPerTrain + ' 吨/列';
  }

  /** 时效：⌈运量 ÷ 运力⌉，运力>0 时最小 1；运力为 0 返回 0（不可估算） */
  function leadTime(qty, capacity) {
    var q = Number(qty) || 0;
    var c = Number(capacity) || 0;
    if (!(c > 0) || !(q > 0)) return 0;
    return Math.max(1, Math.ceil(q / c));
  }

  /** 通道默认运力基准（用于运力行 idleCapacity 预填） */
  function defaultCapacityOf(mode) {
    return channelOf(mode).channelType === 'road'
      ? CAPABILITY.roadTonsPerDay
      : CAPABILITY.railTonsPerTrain;
  }

  /* ==================== 导出 ==================== */

  return {
    VERSION: VERSION,
    LEG_TYPES: LEG_TYPES,
    CHANNELS: CHANNELS,
    TRANSFER_NODES: TRANSFER_NODES,
    PRICING: PRICING,
    CAPABILITY: CAPABILITY,
    channelOf: channelOf,
    channelTypeOf: channelTypeOf,
    chainOf: chainOf,
    round2: round2,
    deriveQty: deriveQty,
    basisText: basisText,
    leadTime: leadTime,
    defaultCapacityOf: defaultCapacityOf,
  };
}));
