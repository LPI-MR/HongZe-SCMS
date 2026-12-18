// ===== 新建订单页交互逻辑（订单管理模块 · PRD F1-F6）=====
// 数据层：order-new-data.js（HZOrderNewData：登录主体/基础数据/校验/智能方案/组装）
//         flow-data.js（HZFlowData：订单落库/港口/运力/海运航次联动）
// 协作：common/hz-data.js（HZData 基础数据）、customers/data.js（BR-O11 客户库联动）、
//       business-data.js（订单台账同步，经 upsertOrder 自动触发）
(function () {
  'use strict';

  /* ==================== 导航高亮 ==================== */

  // 本页对应的导航路径（与 navbar.html 中 data-path 一致）
  const NAV_PATH = '订单管理';

  function setActiveNav() {
    const navbar = document.getElementById('navbar');
    if (!navbar) return;
    navbar.querySelectorAll('.active').forEach(el => el.classList.remove('active'));
    const item = navbar.querySelector(`[data-path="${NAV_PATH}"]`);
    if (item) item.classList.add('active');
    const group = item ? item.closest('.nav-group') : null;
    if (group) group.classList.add('open');
  }

  const navbar = document.getElementById('navbar');
  if (navbar && navbar.children.length) {
    setActiveNav();
  } else {
    document.addEventListener('navbar:loaded', setActiveNav, { once: true });
  }

  /* ==================== 依赖与元素 ==================== */

  const D = window.HZOrderNewData;
  const data = window.HZFlowData;
  const hz = window.HZData;
  const $ = id => document.getElementById(id);

  // 编辑态：带 ?id= 进入时为「订单录入（编辑）」——统一第①步的唯一实现，
  // 替代原 order-form 旧页，避免两套表单/校验/口径并存。
  const editId = new URLSearchParams(location.search).get('id') || '';
  let editingOrder = null;

  const els = {
    sumSubject: $('sum-subject'),
    sumCore: $('sum-core'),
    subjectCompany: $('subject-company'),
    subjectContact: $('subject-contact'),
    subjectPhone: $('subject-phone'),
    mine: $('f-mine'), panelMine: $('panel-mine'),
    category: $('f-category'), panelCategory: $('panel-category'),
    cargoName: $('f-cargoName'), panelCargoName: $('panel-cargoName'),
    cargoQuality: $('f-cargoQuality'),
    tonnage: $('f-tonnage'), price: $('f-price'),
    port: $('f-port'), panelPort: $('panel-port'),
    arrivalAt: $('f-arrivalAt'),
    arrivalAtValue: $('f-arrivalAt-value'),
    pageTitle: $('page-title'), pageSub: $('page-sub'),
    custSection: $('cust-section'), custList: $('cust-list'),
    custDiff: $('cust-diff'), sumCust: $('sum-cust'), btnAddCust: $('btn-add-cust'),
    wharfChips: $('wharf-chips'), wharfHint: $('wharf-hint'),
    vessel: $('f-vessel'),
    pickupTime: $('f-pickupTime'), pickupPlan: $('f-pickupPlan'), customsNode: $('f-customsNode'),
    destStations: $('dest-stations'), destYards: $('dest-yards'), destSteels: $('dest-steels'),
    destPath: $('dest-path'), destClear: $('dest-clear'),
    planStatus: $('plan-status'), planFail: $('plan-fail'),
    planRetry: $('plan-retry'), channelBlock: $('channel-block'),
    sumPlan: $('sum-plan'),
    vesselType: $('v-type'),
    btnSubmit: $('btn-submit'), btnReset: $('btn-reset'),
    successMask: $('success-mask'), successOrderId: $('success-order-id'),
    btnGoPort: $('btn-go-port'), btnGoDetail: $('btn-go-detail'),
    toast: $('toast'),
  };

  // 字段 → 输入元素映射（校验错误定位用；destination/subject 走区块滚动）
  const FIELD_INPUT = {
    mine: els.mine, category: els.category, cargoName: els.cargoName,
    cargoQuality: els.cargoQuality, tonnage: els.tonnage, price: els.price, port: els.port,
    arrivalAt: els.arrivalAt,
    pickupTime: els.pickupTime, pickupPlan: els.pickupPlan, customsNode: els.customsNode,
  };

  /* ==================== 页面状态 ==================== */

  const state = {
    subjectRes: null,          // 登录主体解析结果（F2/E1/TBD-01）
    custRows: [],              // 客户分配行（编辑态）：[{id,name,qty}]
    hzMines: [],               // 矿山管理原始数据（品类映射用）
    mineOptions: [],           // 合并后的矿山选项 [{name, categories, grade}]
    mineProducts: [],          // 当前矿山的产品明细（货物名称下拉，矿山管理 products_ext 同源）
    mineProductsFor: '',       // 已加载产品明细的矿山名（避免重复加载）
    portOptions: [],           // 合并后的港口选项 [string]
    hzPorts: [],               // 港口管理原始数据（码头联动数据源，hz_ports_data 同源）
    wharfOptions: [],          // 码头选项 [string]
    wharfsSyncedFor: null,     // 已完成码头联动的港口名（null 防止与空串混淆导致跳过联动）
    pickerArrival: null,       // 到港时间选择器实例（HZDatePicker）
    customers: [],             // 客户库全量（BR-O11 状态联动）
    dest: { station: '', yard: '', steel: '', auto: false }, // 目的地级联状态
    wharfs: [],                // 已选码头（保持点选顺序）
    plansRes: null,            // 最近一次智能方案计算结果（运力预填用）
    channelsRes: null,         // 通道组合优化输出 {combos, selectedIds}（F4 扩展）
    channelToken: 0,           // 通道异步结果防串扰令牌
    submitting: false,         // E8 防重标志
    savedOrder: null,          // 提交成功后的订单（成功浮层跳转携带 id 用）
  };

  /* ==================== 通用提示与校验渲染 ==================== */

  let toastTimer = null;
  function toast(msg, type) {
    els.toast.textContent = msg;
    els.toast.classList.toggle('error', type === 'error');
    els.toast.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => els.toast.classList.remove('show'), 2200);
  }

  // 防 XSS：所有动态文本经 esc 后再进入 innerHTML
  function esc(v) {
    return String(v == null ? '' : v)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  // 单字段错误渲染：hint 文案（err 红 / warn 橙 / ok 绿）+ 输入框红边
  function showHint(field, msg, level) {
    const hint = document.querySelector(`[data-hint="${field}"]`);
    if (!hint) return;
    hint.textContent = msg || '';
    hint.classList.remove('err', 'warn', 'ok');
    if (msg && level) hint.classList.add(level);
    const input = FIELD_INPUT[field];
    if (input) input.setAttribute('data-error', msg ? 'true' : 'false');
  }

  function clearHint(field) { showHint(field, '', ''); }

  /* ==================== 初始化：申请时间（默认当日，可改任意日期） ==================== */

  function initApplyDate() {
    const input = $('f-applyDate');
    if (!input) return;
    const d = new Date();
    const pad = n => String(n).padStart(2, '0');
    input.value = d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
  }

  /* ==================== 初始化：登录主体（F2 / E1 / TBD-01） ==================== */

  function initSubject() {
    state.subjectRes = D.getLoginSubject();
    if (!state.subjectRes.ok) {
      // E1：登录主体缺失，阻断提交（自然信息不可手填，保证主体归属准确）
      els.sumSubject.textContent = '未获取';
      els.btnSubmit.disabled = true;
      return;
    }
    const s = state.subjectRes.subject;
    els.subjectCompany.value = s.company;
    els.subjectContact.value = s.contact || '—';
    els.subjectPhone.value = s.phone;
    els.sumSubject.textContent = s.company;
  }

  /* ==================== 初始化：基础数据（F3 / TBD-02 / E7） ==================== */

  function initMineOptions() {
    try { state.hzMines = hz.list('mines') || []; } catch (e) { state.hzMines = []; }
    state.mineOptions = D.listMineOptions(state.hzMines);
  }

  function initPortOptions() {
    let ports = [], dictPorts = [];
    try { ports = hz.list('ports') || []; } catch (e) { ports = []; }
    try { dictPorts = hz.dict('dischargePorts') || []; } catch (e) { dictPorts = []; }
    state.hzPorts = ports; // 码头联动数据源（港口管理 hz_ports_data）
    state.portOptions = D.listPortOptions(ports, dictPorts);
    // E7：港口基础数据为空时提示联系运营维护（种子兜底后仍为空仅发生于覆盖键被清空的场景）
    if (!state.portOptions.length) {
      showHint('port', D.MSG.noBaseData, 'warn');
    }
  }

  /* ==================== 码头多选与港口联动（来源：港口管理 hz_ports_data.wharfs） ==================== */

  // 码头提示条：空态引导（默认）/ ok（带出成功）/ warn（回退通用清单）
  function showWharfHint(msg, level) {
    els.wharfHint.hidden = !msg;
    els.wharfHint.textContent = msg || '';
    els.wharfHint.classList.remove('err', 'warn', 'ok');
    if (msg && level) els.wharfHint.classList.add(level);
  }

  function renderWharfChips() {
    els.wharfChips.innerHTML = '';
    state.wharfOptions.forEach(name => {
      const chip = document.createElement('button');
      chip.type = 'button';
      // 重渲染（如切港联动）后按已选状态回填 .on，避免选中态丢失
      chip.className = 'chip' + (state.wharfs.indexOf(name) >= 0 ? ' on' : '');
      chip.textContent = name;
      chip.setAttribute('aria-pressed', state.wharfs.indexOf(name) >= 0 ? 'true' : 'false');
      chip.addEventListener('click', () => {
        const idx = state.wharfs.indexOf(name);
        if (idx >= 0) { state.wharfs.splice(idx, 1); chip.classList.remove('on'); chip.setAttribute('aria-pressed', 'false'); }
        else { state.wharfs.push(name); chip.classList.add('on'); chip.setAttribute('aria-pressed', 'true'); }
        refreshCoreSummary();
      });
      els.wharfChips.appendChild(chip);
    });
  }

  // 港口变化 → 刷新码头清单：命中且已维护按港口带出；未维护/未命中回退通用清单并提示；
  // 港口切换后仅保留新清单内的已选码头，避免跨港脏数据。
  function syncWharfsToPort() {
    const portName = els.port.value.trim();
    if (state.wharfsSyncedFor === portName) return;
    state.wharfsSyncedFor = portName;
    if (!portName) {
      state.wharfOptions = [];
      state.wharfs = [];
      renderWharfChips();
      showWharfHint('请先选择到达港口，将按「港口管理」带出该港码头清单', '');
      return;
    }
    const hit = D.listWharfsForPort(state.hzPorts, portName);
    if (hit.matched && hit.list.length) {
      state.wharfOptions = hit.list;
      showWharfHint('已显示「' + portName + '」码头清单（来源：港口管理）', 'ok');
    } else if (hit.matched) {
      state.wharfOptions = D.listWharfOptions();
      showWharfHint('「' + portName + '」暂未维护码头清单，已显示通用清单（可在港口管理中补充）', 'warn');
    } else {
      // 港口管理未初始化/未命中时按内置种子兜底（与 listPortOptions 种子兜底同模式）
      const seed = D.wharfSeedOf(portName);
      if (seed.length) {
        state.wharfOptions = seed;
        showWharfHint('已显示「' + portName + '」码头清单（默认，可在港口管理中维护）', 'ok');
      } else {
        state.wharfOptions = D.listWharfOptions();
        showWharfHint('未在「港口管理」中找到「' + portName + '」，已显示通用码头清单', 'warn');
      }
    }
    state.wharfs = state.wharfs.filter(w => state.wharfOptions.indexOf(w) >= 0);
    renderWharfChips();
  }

  // 手动输入港口名（非点选）同样联动；轻防抖避免逐字渲染
  let wharfSyncTimer = null;
  function initWharfSection() {
    els.port.addEventListener('input', () => {
      clearTimeout(wharfSyncTimer);
      wharfSyncTimer = setTimeout(syncWharfsToPort, 150);
    });
    syncWharfsToPort();
  }

  function initVesselType() {
    els.vesselType.innerHTML = '<option value="">请选择船型类别</option>' +
      D.VESSEL_TYPES.map(t => `<option value="${esc(t)}">${esc(t)}</option>`).join('');
  }

  /* ==================== 搜索下拉（矿山 / 港口） ==================== */

  function setupSS(input, panel, opts) {
    function close() { panel.classList.remove('open'); }
    function render() {
      const q = input.value.trim();
      const all = opts.getOptions() || [];
      const items = all.filter(v => !q || v.indexOf(q) >= 0);
      panel.innerHTML = '';
      if (!items.length) {
        const empty = document.createElement('div');
        empty.className = 'ss-empty';
        const emptyText = typeof opts.emptyText === 'function' ? opts.emptyText() : opts.emptyText;
        empty.textContent = all.length ? '无匹配项' : (emptyText || D.MSG.noBaseData);
        panel.appendChild(empty);
      } else {
        items.forEach(v => {
          const opt = document.createElement('div');
          opt.className = 'ss-option';
          opt.textContent = v;
          opt.addEventListener('mousedown', e => {
            e.preventDefault(); // 先于 input blur 触发，保证点选生效
            input.value = v;
            close();
            opts.onPick(v);
          });
          panel.appendChild(opt);
        });
      }
      panel.classList.add('open');
    }
    input.addEventListener('focus', render);
    input.addEventListener('input', render);
    input.addEventListener('blur', () => setTimeout(close, 120));
  }

  function initMineSS() {
    setupSS(els.mine, els.panelMine, {
      getOptions: () => state.mineOptions.map(m => m.name),
      onPick: onMinePick,
      emptyText: D.MSG.noBaseData,
    });
  }

  function onMinePick(name) {
    clearHint('mine');
    // 品类选项随矿山刷新：清空旧值待重选（选项来自该矿山产品明细的 category 大类）
    els.category.value = '';
    clearHint('category');
    // 货物名称可选项刷新：加载该矿山产品明细（矿山管理 products_ext 同源，联动带出品质）
    ensureMineProducts();
    // 原货品/品质不属新矿山时清空，避免跨矿山脏数据（手动输入的不在产品清单内，同样重选）
    const cur = els.cargoName.value.trim();
    if (cur && !state.mineProducts.some(p => p.name === cur)) {
      els.cargoName.value = '';
      els.cargoQuality.value = '';
      clearHint('cargoName');
      clearHint('cargoQuality');
    }
    refreshCoreSummary();
    scheduleRefreshPlans(); // A7：矿山联动清空品类/货物，方案输入变化需重算
  }

  /* ==================== 品类下拉（矿山产品明细 category 同源） ==================== */

  // 品类选项 = 所选矿山产品明细的 category 大类去重（如铁矿石/铜精矿）；
  // 矿山无产品明细时下拉空态引导，品类支持手动输入兜底。
  function initCategorySS() {
    setupSS(els.category, els.panelCategory, {
      getOptions: () => {
        ensureMineProducts(); // 支持手动输入矿山名后直接打开品类下拉的场景
        return D.listMineCategories(els.mine.value.trim(), state.hzMines);
      },
      onPick: onCategoryPick,
      emptyText: () => {
        if (!els.mine.value.trim()) return '请先选择来源矿山';
        return '该矿山暂无品类数据，可手动输入';
      },
    });
  }

  // 选中品类 → 货物名称下拉按品类过滤；已选产品不属于新品类时清空（连带品质）
  function onCategoryPick(name) {
    clearHint('category');
    const cur = els.cargoName.value.trim();
    if (cur) {
      const p = D.findMineProduct(els.mine.value.trim(), cur, state.hzMines);
      if (p && p.category && p.category !== name) {
        els.cargoName.value = '';
        els.cargoQuality.value = '';
        clearHint('cargoName');
        clearHint('cargoQuality');
      }
    }
    refreshCoreSummary();
    scheduleRefreshPlans(); // A7：品类参与通道组合 goods 匹配，变化需重算
  }

  /* ==================== 货物名称：矿山产品下拉（矿山管理 products_ext 同源） ==================== */

  // 按当前矿山加载产品明细（带缓存守卫：矿山未变化不重复加载）
  function ensureMineProducts() {
    const mine = els.mine.value.trim();
    if (state.mineProductsFor === mine) return;
    state.mineProductsFor = mine;
    state.mineProducts = mine ? D.listMineProducts(mine, state.hzMines) : [];
  }

  function initCargoSS() {
    setupSS(els.cargoName, els.panelCargoName, {
      getOptions: () => {
        ensureMineProducts(); // 支持手动输入矿山名后直接打开货物下拉的场景
        // 已选品类时按品类过滤（明细缺 category 的项不参与过滤，避免数据不全时漏选）
        const cat = els.category.value.trim();
        const list = cat
          ? state.mineProducts.filter(p => !p.category || p.category === cat)
          : state.mineProducts;
        return list.map(p => p.name);
      },
      onPick: onProductPick,
      emptyText: () => {
        if (!els.mine.value.trim()) return '请先选择来源矿山';
        return state.mineProducts.length ? D.MSG.noBaseData : '该矿山暂无产品明细，可手动输入';
      },
    });
  }

  // 选中产品 → 货物品质自动带出（品位/粒度/水分，与矿山管理产品详情同源），仍可修改
  function onProductPick(name) {
    clearHint('cargoName');
    const p = D.findMineProduct(els.mine.value.trim(), name, state.hzMines);
    const q = p ? D.qualityOfProduct(p) : '';
    if (q) {
      els.cargoQuality.value = q;
      showHint('cargoQuality', '已自动带出，可修改', 'ok');
    } else {
      // 回退项（仅名称/无明细）：品质留空由用户手填
      showHint('cargoQuality', '该产品无品质明细，请手动填写', 'warn');
    }
    refreshCoreSummary();
    scheduleRefreshPlans(); // A7：货物名称为组合 goods 入参，变化需重算
  }

  function initPortSS() {
    setupSS(els.port, els.panelPort, {
      getOptions: () => state.portOptions,
      onPick: name => {
        clearHint('port');
        syncWharfsToPort(); // 码头联动：按所选港口带出码头清单
        refreshCoreSummary();
        scheduleRefreshPlans(); // A7：港口为闸门条件，点选赋值不派发 input 事件，需显式触发
      },
      emptyText: D.MSG.noBaseData,
    });
  }

  /* ==================== 目的地级联（G4 / A4 / A5 / BR-O11 / E5） ==================== */

  function renderDestStations() {
    const stations = D.listStations();
    els.destStations.innerHTML = '';
    if (!stations.length) {
      els.destStations.innerHTML = `<div class="dest-empty">${esc(D.MSG.noBaseData)}</div>`;
      return;
    }
    stations.forEach(st => {
      const opt = document.createElement('div');
      opt.className = 'dest-opt' + (state.dest.station === st ? ' on' : '');
      opt.textContent = st;
      opt.addEventListener('click', () => {
        state.dest = { station: st, yard: '', steel: '', auto: false };
        renderDest();
        refreshCoreSummary();
        scheduleRefreshPlans(); // A7：目的地为闸门条件，站点切换重置堆场后需重算
      });
      els.destStations.appendChild(opt);
    });
  }

  function renderDestYards() {
    els.destYards.innerHTML = '';
    if (!state.dest.station) {
      els.destYards.innerHTML = '<div class="dest-empty">请先选择铁路站</div>';
      return;
    }
    const yards = D.listYards(state.dest.station);
    if (!yards.length) {
      els.destYards.innerHTML = `<div class="dest-empty">${esc(D.MSG.noBaseData)}</div>`;
      return;
    }
    yards.forEach(yd => {
      const opt = document.createElement('div');
      opt.className = 'dest-opt' + (state.dest.yard === yd ? ' on' : '');
      opt.textContent = yd;
      opt.addEventListener('click', () => {
        state.dest.yard = yd;
        state.dest.steel = '';
        // A5 反向关联：未显式选择铁路站时，由堆场带出所属站点并标注「自动带出」
        // （用户已显式选站的场景不标注，保持用户选择口径）
        const st = D.resolveStationOfYard(yd);
        if (st && !state.dest.station) {
          state.dest.station = st;
          state.dest.auto = true;
        } else if (st && st !== state.dest.station) {
          state.dest.station = st; // 堆场归属站点与显式所选不一致时，以堆场归属为准
        }
        renderDest();
        clearHint('destination');
        refreshCoreSummary();
        scheduleRefreshPlans(); // A7：选至堆场即闸门齐备，自动生成方案（用户常规自上而下填写顺序的关键触发点）
      });
      els.destYards.appendChild(opt);
    });
  }

  function renderDestSteels() {
    els.destSteels.innerHTML = '';
    if (!state.dest.yard) {
      els.destSteels.innerHTML = '<div class="dest-empty">请先选择堆场</div>';
      return;
    }
    // BR-O11：目录钢厂与客户库联动，非「正常」状态置灰不可选
    let all = [], allowed = [];
    const entry = D.getDestCatalog().find(s => s.station === state.dest.station);
    const yardEntry = entry ? entry.yards.find(y => y.yard === state.dest.yard) : null;
    all = yardEntry ? yardEntry.steels : [];
    allowed = D.listSteels(state.dest.yard, state.customers);
    if (!all.length) {
      els.destSteels.innerHTML = `<div class="dest-empty">${esc(D.MSG.noBaseData)}</div>`;
      return;
    }
    all.forEach(name => {
      const disabled = allowed.indexOf(name) < 0;
      const opt = document.createElement('div');
      opt.className = 'dest-opt' + (state.dest.steel === name ? ' on' : '') + (disabled ? ' disabled' : '');
      opt.textContent = name;
      if (disabled) {
        opt.title = '该客户在客户库中状态异常（停用/待审核/已驳回），不可选用';
      } else {
        opt.title = '选填：作为末端收货钢厂';
        opt.addEventListener('click', () => {
          state.dest.steel = state.dest.steel === name ? '' : name; // 支持取消选择
          renderDest();
          refreshCoreSummary();
          scheduleRefreshPlans(); // A7：钢厂参与 destination 组合入参，变化需重算
        });
      }
      els.destSteels.appendChild(opt);
    });
  }

  function renderDestPath() {
    const ev = D.evalDestination(state.dest);
    if (!ev.path) {
      els.destPath.innerHTML = '未选择';
      return;
    }
    // 路径回显：站点（自动带出标注）/ 堆场 / 钢厂
    const parts = [];
    if (ev.station) {
      parts.push(esc(ev.station) + (state.dest.auto ? '<span class="auto-tag">自动带出</span>' : ''));
    }
    if (ev.yard) parts.push(esc(ev.yard));
    if (ev.steel) parts.push(esc(ev.steel));
    els.destPath.innerHTML = parts.join(' / ');
  }

  function renderDest() {
    renderDestStations();
    renderDestYards();
    renderDestSteels();
    renderDestPath();
  }

  function initDest() {
    try { state.customers = (window.HZCustomerData && window.HZCustomerData.loadStore()) || []; }
    catch (e) { state.customers = []; }
    els.destClear.addEventListener('click', () => {
      state.dest = { station: '', yard: '', steel: '', auto: false };
      clearHint('destination');
      renderDest();
      refreshCoreSummary();
      scheduleRefreshPlans(); // A7：清除目的地后闸门不再齐备，方案回退「待触发」提示
    });
    renderDest();
  }

  // 目的地实时提示：仅选站点未至堆场时给出引导（E5 完整校验在提交时执行）
  function validateDestLive() {
    const ev = D.evalDestination(state.dest);
    if (ev.level === 1) {
      showHint('destination', '请继续选择堆场（目的地需选至堆场）', 'warn');
    } else {
      clearHint('destination');
    }
  }

  /* ==================== 智能方案（F4 / A7 / E6 / E7） ==================== */

  let planTimer = null;
  // A7 自动刷新：相关输入变化后自动重算（轻微防抖，无按钮）
  function scheduleRefreshPlans() {
    clearTimeout(planTimer);
    planTimer = setTimeout(refreshPlans, 150);
  }

  function refreshPlans() {
    let res;
    try {
      res = D.computeSmartPlans(collectCore());
      els.planFail.hidden = true;
      state.planError = false;
    } catch (e) {
      // E6：生成失败，展示重试入口
      state.planError = true;
      state.plansRes = null;
      state.channelsRes = null;
      els.planStatus.hidden = true;
      els.planFail.hidden = false;
      renderChannels();
      els.sumPlan.textContent = '生成失败';
      return;
    }
    state.plansRes = res;
    renderPlanStatus(res);
    // 通道组合为智能方案唯一展示（原 plans[] 双轨已合并）
    refreshChannels();
  }

  // 仅更新方案状态提示（方案卡由通道组合列表统一渲染）
  function renderPlanStatus(res) {
    els.planFail.hidden = true;
    els.planStatus.hidden = false;
    if (!res.triggered) {
      els.planStatus.className = 'plan-status';
      els.planStatus.textContent = '补全「' + res.missing.join('、') + '」后自动生成运输方案';
      els.sumPlan.textContent = '待触发';
      return;
    }
    els.planStatus.className = 'plan-status ok';
    els.planStatus.textContent = '已自动生成可行通道组合（' + res.line + '）· 按全链路总成本升序 · 随输入自动刷新';
    els.sumPlan.textContent = '已生成';
  }

  /* ==================== 智能通道组合（F4 扩展） ==================== */

  // 优化器输出 → 页面状态：全部可行组合按全链路总成本升序，默认勾选首个精确计价组合
  async function refreshChannels() {
    const res = state.plansRes;
    const token = ++state.channelToken;
    if (!window.HZChannelOptimizer || !res || !res.triggered) {
      state.channelsRes = null;
      renderChannels();
      return;
    }
    const core = collectCore();
    const category = (els.category && els.category.value.trim()) || '';
    try {
      const datasets = await Promise.all([
        HZDB.get('ports'), HZDB.get('rails'), HZDB.get('stations'),
        HZDB.get('warehouses'), HZDB.get('fleets'),
        HZDB.get('truckPrices'), HZDB.get('railPrices'),
      ]);
      if (token !== state.channelToken) return; // 输入已变化，丢弃过期结果
      const out = window.HZChannelOptimizer.build({
        port: core.port,
        destination: core.destination,
        tonnage: Number(core.tonnage) || 0,
        goods: core.cargoName,
        category: category,
      }, {
        ports: datasets[0], rails: datasets[1], stations: datasets[2],
        warehouses: datasets[3], fleets: datasets[4],
        truckPrices: datasets[5], railPrices: datasets[6],
        // 转运节点复用 flow-data 唯一定义（避免常量重复）
        transferStations: (data && data.TRANSFER_OPTIONS) || [],
      });
      // 默认勾选：首个「精确计价」组合（成本最优），无精确计价则留空由人工判断
      const firstComputed = out.combos.find(c => c.effSource === 'computed');
      state.channelsRes = {
        combos: out.combos,
        meta: out.meta,
        selectedIds: firstComputed ? [firstComputed.id] : [],
      };
    } catch (e) {
      if (token !== state.channelToken) return;
      console.warn('通道组合生成失败：', e);
      state.channelsRes = null;
    }
    renderChannels();
  }

  const SRC_TAG = {
    computed: { cls: 'src-computed', text: '精确计价' },
    port_channel: { cls: 'src-port', text: '港口通道综合报价' },
    none: { cls: 'src-missing', text: '费率缺失' },
  };

  function channelCardHtml(c) {
    const tag = SRC_TAG[c.effSource] || SRC_TAG.none;
    const selected = state.channelsRes.selectedIds.indexOf(c.id) >= 0;
    const costText = c.totalCost != null
      ? '<span class="channel-cost-unit">元/吨</span> · 合计 '
        + esc(Number(c.totalAmount).toLocaleString('zh-CN', { maximumFractionDigits: 2 }))
        + ' 元'
      : '<span class="channel-cost-unit">待补全</span>';
    const legs = (c.legs || []).map(l =>
      '<div class="channel-leg">' +
      '<span class="channel-leg-name">' + esc(l.name) + '</span>' +
      '<span class="channel-leg-note">' + esc(l.note) + '</span>' +
      (l.price != null
        ? '<span class="channel-leg-price">' + esc(l.price) + ' 元/吨</span>'
        : '<span class="channel-leg-price miss">待补</span>') +
      '</div>').join('');
    const tags = [];
    tags.push('<span class="channel-tag">' + esc(c.label) + '</span>');
    // 运量派生（原 plans[] 的列数/车数/天数，合并入通道卡）
    if (c.qty && c.qty.qty) {
      let qtyText = '需 ' + esc(c.qty.qty) + ' ' + esc(c.qty.unit);
      if (c.qty.road) qtyText += ' + 短驳 ' + esc(c.qty.road.qty) + ' ' + esc(c.qty.road.unit);
      tags.push('<span class="channel-tag">' + qtyText + '</span>');
    }
    if (c.line) tags.push('<span class="channel-tag">' + esc(c.line) + '</span>');
    if (c.carriers && c.carriers.rail) tags.push('<span class="channel-tag">铁路：' + esc(c.carriers.rail) + '</span>');
    if (c.carriers && c.carriers.road && c.carriers.road.length) {
      tags.push('<span class="channel-tag">汽运可选：' + esc(c.carriers.road.join('、')) + '</span>');
    }
    if (c.warehouse) tags.push('<span class="channel-tag">仓储：' + esc(c.warehouse.name) + '</span>');
    if (c.basis) tags.push('<span class="channel-tag">' + esc(c.basis) + '</span>');
    return '<div class="channel-card' + (selected ? ' selected' : '') + '" data-chan="' + esc(c.id) + '">' +
      '<input type="checkbox" class="channel-check" data-chan-check="' + esc(c.id) + '"' + (selected ? ' checked' : '') + ' aria-label="选用该通道组合">' +
      '<div class="channel-main">' +
      '<div class="channel-line1">' +
      '<span class="channel-rank' + (c.rank === 1 && c.effSource === 'computed' ? ' top' : '') + '">#' + c.rank + '</span>' +
      '<span class="channel-mode">' + esc(c.label) + '</span>' +
      '<span class="channel-cost">' + (c.totalCost != null ? esc(c.totalCost) : '—') + ' ' + costText + '</span>' +
      '</div>' +
      '<div class="channel-path">' + esc(c.path) + '</div>' +
      '<div class="channel-tags">' + tags.join('') + '<span class="channel-tag ' + tag.cls + '">' + tag.text + '</span></div>' +
      (c.missingLegs && c.missingLegs.length
        ? '<div class="channel-missing">缺失费率：' + esc(c.missingLegs.join('；')) + '</div>' : '') +
      (legs ? '<div class="channel-legs">' + legs + '</div>' : '') +
      '</div></div>';
  }

  function renderChannels() {
    const block = els.channelBlock;
    if (!block) return;
    const res = state.plansRes;
    if (!state.channelsRes || !res || !res.triggered) {
      block.hidden = true;
      block.innerHTML = '';
      return;
    }
    const { combos, selectedIds } = state.channelsRes;
    const n = combos.length;
    const head = '<div class="channel-head">' +
      '<span class="channel-head-title">通道组合推荐（' + n + ' 条可行路径 · 按全链路总成本升序）</span>' +
      '<span class="channel-head-note">勾选的组合将带入运力方案自动生成运力行</span>' +
      '</div>';
    block.innerHTML = head + '<div class="channel-list">' +
      combos.map(channelCardHtml).join('') + '</div>';
    block.hidden = false;

    // 勾选交互（事件委托）
    block.querySelectorAll('[data-chan-check]').forEach(box => {
      box.addEventListener('change', () => {
        const id = box.getAttribute('data-chan-check');
        const sel = state.channelsRes.selectedIds;
        const i = sel.indexOf(id);
        if (box.checked && i < 0) sel.push(id);
        if (!box.checked && i >= 0) sel.splice(i, 1);
        const card = block.querySelector('[data-chan="' + id + '"]');
        if (card) card.classList.toggle('selected', box.checked);
      });
    });
  }

  /* ==================== 取值与摘要 ==================== */

  function collectCore() {
    return {
      mine: els.mine.value.trim(),
      cargoName: els.cargoName.value.trim(),
      cargoQuality: els.cargoQuality.value.trim(),
      tonnage: els.tonnage.value.trim(),
      price: els.price.value.trim(),
      port: els.port.value.trim(),
      destination: { station: state.dest.station, yard: state.dest.yard, steel: state.dest.steel },
    };
  }

  function refreshCoreSummary() {
    const core = collectCore();
    const ev = D.evalDestination(core.destination);
    const bits = [];
    if (core.mine) bits.push(core.mine);
    if (core.port) bits.push(core.port);
    if (core.tonnage) bits.push(D.fmtNum(core.tonnage) + ' 吨');
    if (ev.path) bits.push('→ ' + ev.path);
    els.sumCore.textContent = bits.length ? bits.join(' · ') : '未填写';
    validateDestLive();
    if (els.custSection && !els.custSection.hidden) refreshCustSummary(); // 吨数变化联动客户分配差额
  }

  /* ==================== 校验（blur 即时 + 提交全量） ==================== */

  function initBlurValidation() {
    els.tonnage.addEventListener('blur', () => {
      showHint('tonnage', D.validateTonnage(els.tonnage.value.trim()), 'err');
      refreshCoreSummary();
    });
    els.price.addEventListener('blur', () => {
      showHint('price', D.validatePrice(els.price.value.trim()), 'err');
    });
  }

  // 提交全量校验：按 BR-O03 字段顺序定位首个错误并滚动聚焦
  function renderFormErrors(res) {
    ['mine', 'category', 'cargoName', 'cargoQuality', 'tonnage', 'price', 'port',
      'arrivalAt', 'pickupTime', 'pickupPlan', 'customsNode', 'destination'].forEach(f => {
      const msg = res.errors[f] || '';
      if (msg) showHint(f, msg, 'err');
      else if (f !== 'mine' && f !== 'port') clearHint(f);
    });
  }

  function focusFirstError(field) {
    if (field === '_subject') {
      // E1：登录主体缺失，滚动至顶部基础信息区块
      els.sumSubject.scrollIntoView({ behavior: 'smooth', block: 'center' });
      return;
    }
    if (field === 'destination') {
      $('dest-cascade').scrollIntoView({ behavior: 'smooth', block: 'center' });
      return;
    }
    const input = FIELD_INPUT[field];
    if (input) {
      input.scrollIntoView({ behavior: 'smooth', block: 'center' });
      try { input.focus(); } catch (e) { /* readonly 等不可聚焦场景忽略 */ }
    }
  }

  /* ==================== 提交（F6 / TBD-08 / TBD-10 / E8 / E9） ==================== */

  function collectPayload() {
    return {
      mine: els.mine.value.trim(),
      category: els.category.value.trim(),
      cargoName: els.cargoName.value.trim(),
      cargoQuality: els.cargoQuality.value.trim(),
      tonnage: els.tonnage.value.trim(),
      price: els.price.value.trim(),
      port: els.port.value.trim(),
      // 时间机器值由 HZDatePicker 写入隐藏域（口径与原生 datetime-local 一致）
      arrivalAt: els.arrivalAtValue.value,
      wharfs: state.wharfs.slice(),
      vessel: els.vessel.value.trim(),
      destination: { station: state.dest.station, yard: state.dest.yard, steel: state.dest.steel },
      vesselInfo: {
        company: $('v-company').value,
        scale: $('v-scale').value,
        type: els.vesselType.value,
        route: $('v-route').value,
        runTime: $('v-runTime').value,
        seaPrice: $('v-seaPrice').value,
        cycleTime: $('v-cycleTime').value,
        shipper: $('v-shipper').value,
        consignee: $('v-consignee').value,
      },
      pickupTime: $('f-pickupTime').value,
      pickupPlan: els.pickupPlan.value.trim(),
      customsNode: els.customsNode.value.trim(),
      plans: mergeChannels(state.plansRes, state.channelsRes),
    };
  }

  // F4 扩展：智能方案结果合并通道组合与勾选（未触发时保持原样）
  function mergeChannels(plansRes, channelsRes) {
    if (!plansRes) return { triggered: false, missing: [], plans: [] };
    if (!channelsRes) return plansRes;
    return Object.assign({}, plansRes, {
      channels: channelsRes.combos,
      selectedChannelIds: channelsRes.selectedIds.slice(),
    });
  }

  // F8：对比上游关键字段（吨数/港口/目的地），返回变更字段中文名列表（供下游失效标记）
  function diffDownstreamFields(prev, next) {
    const fields = [];
    if ((Number(prev.cargoTotal) || 0) !== (Number(next.cargoTotal) || 0)) fields.push('吨数');
    if (String(prev.destPort || '') !== String(next.destPort || '')) fields.push('港口');
    const pd = prev.destination || {}, nd = next.destination || {};
    if (String(pd.station || '') !== String(nd.station || '') ||
        String(pd.yard || '') !== String(nd.yard || '') ||
        String(pd.steel || '') !== String(nd.steel || '')) fields.push('目的地');
    return fields;
  }

  async function submitOrder() {
    if (state.submitting) return; // E8 防重：提交期间忽略重复点击
    const payload = collectPayload();
    const res = D.validateForm(payload, state.subjectRes);
    renderFormErrors(res);
    if (!res.ok) {
      focusFirstError(res.firstField);
      toast('请先完善表单必填项', 'error');
      return;
    }
    state.submitting = true;
    try {
      // 组装 flow 订单（新建/编辑共用同一组装口径）
      const order = D.buildOrder(payload, state.subjectRes);
      const nowIso = new Date().toISOString();
      if (editingOrder) {
        // 编辑态：保留原单标识/状态/创建时间与未知字段，仅增量覆盖表单可见字段
        order.id = editingOrder.id;
        order.status = editingOrder.status || 'port';
        order.createdAt = editingOrder.createdAt || nowIso;
        // F8：保留数据治理字段（下游确认标记 / 上游回改记录），不随表单保存丢失
        if (editingOrder.staleAck) order.staleAck = editingOrder.staleAck;
        if (editingOrder.staleDownstream) order.staleDownstream = editingOrder.staleDownstream;
        // F8：吨数/港口/目的地任一变化 → 标记下游数据待核对（随本次保存一并落库）
        const diffFields = diffDownstreamFields(editingOrder, order);
        if (diffFields.length) {
          order.staleDownstream = { at: nowIso, fields: diffFields };
        }
        // 客户分配（编辑态）：以本表单分配行覆盖；全空时保留原值避免丢失
        const assigned = state.custRows
          .filter(c => (c.name || '').trim())
          .map(c => ({ id: c.id, name: c.name.trim(), qty: Number(c.qty) || 0 }));
        if (assigned.length) order.customers = assigned;
        else if (Array.isArray(editingOrder.customers) && editingOrder.customers.length) {
          order.customers = editingOrder.customers;
        }
      } else {
        // 新建态：提交即进入「待港口」状态（F6①）
        order.id = data.genOrderId();
        order.status = 'port';
        order.createdAt = nowIso;
      }
      order.updatedAt = nowIso;
      // 落库并联动：订单台账（达同步点时）+ 海运航次（船名与吨数齐备时，vessel_info 9 项随单同步）
      // 任一写库失败（HZDB 已 toast）：保留表单供重试
      if (!await data.saveOrder(order)) return;
      if (editingOrder) {
        // 编辑态：港口/运力已由后续环节维护，不再重复预填（避免覆盖人工数据）
        state.savedOrder = order;
        toast('已保存订单修改');
        return;
      }
      // F2 预写收敛：港口信息/运力方案不再建单时预写落库，由②③环节页自行提交（智能通道导入仍可认领 chanId）
      state.savedOrder = order; // 成功浮层跳转（进入港口信息 / 订单详情）携带订单 id
      // 提交成功浮层（TBD-08：进入下一步为主操作）
      els.successOrderId.textContent = order.id;
      els.successMask.hidden = false;
    } catch (e) {
      // E9：保存失败保留表单，提示重试
      toast('保存失败，请重试', 'error');
    } finally {
      state.submitting = false;
    }
  }

  /* ==================== 重置 ==================== */

  function resetForm() {
    els.mine.value = '';
    els.category.value = '';
    els.cargoName.value = '';
    els.cargoQuality.value = '';
    state.mineProducts = [];
    state.mineProductsFor = '';
    els.tonnage.value = '';
    els.price.value = '';
    els.port.value = '';
    // 时间选择器置空（展示回占位文案，隐藏域同步清空）
    if (state.pickerArrival) state.pickerArrival.clear();
    els.vessel.value = '';
    els.pickupTime.value = '';
    els.pickupPlan.value = '';
    els.customsNode.value = '';
    state.wharfs = [];
    state.wharfsSyncedFor = null; // 强制重联动，回到「请先选择港口」空态
    syncWharfsToPort();
    ['mine', 'category', 'cargoName', 'cargoQuality', 'tonnage', 'price', 'port',
      'arrivalAt', 'destination']
      .forEach(clearHint);
    state.dest = { station: '', yard: '', steel: '', auto: false };
    ['v-company', 'v-scale', 'v-route', 'v-runTime', 'v-seaPrice', 'v-cycleTime', 'v-shipper', 'v-consignee']
      .forEach(id => { $(id).value = ''; });
    els.vesselType.value = '';
    renderDest();
    refreshCoreSummary();
    toast('已重置');
  }

  /* ==================== 日期时间选择（Apple 风格日历弹层） ==================== */

  // 到港时间：HZDatePicker 承担展示与机器值写入（隐藏域），页面仅接线
  function initDatePickers() {
    if (!window.HZDatePicker) return; // 组件缺失时静默降级，隐藏域仍可承载值
    state.pickerArrival = window.HZDatePicker.attach(els.arrivalAt, { hiddenInput: els.arrivalAtValue });
  }

  /* ==================== 事件绑定与启动 ==================== */

  function bindEvents() {
    document.querySelectorAll('[data-collapse]').forEach(head => {
      head.addEventListener('click', () => {
        head.closest('.flow-collapse').classList.toggle('open');
      });
    });
    els.btnSubmit.addEventListener('click', submitOrder);
    els.btnReset.addEventListener('click', resetForm);
    // A7 智能方案自动刷新：吨数/矿山/港口输入变化后重算；
    // 矿山/港口点选与目的地级联不派发 input 事件，由各回调内的 scheduleRefreshPlans 显式触发
    els.tonnage.addEventListener('input', () => {
      scheduleRefreshPlans();
      refreshCoreSummary(); // 吨数实时进入核心摘要并联动客户分配差额（方案与摘要保持一致）
    });
    els.mine.addEventListener('input', scheduleRefreshPlans);
    els.port.addEventListener('input', scheduleRefreshPlans);
    els.planRetry.addEventListener('click', refreshPlans); // E6 重试
    els.btnGoPort.addEventListener('click', () => {
      location.href = '/business/flow/order-port.html?id=' + encodeURIComponent(state.savedOrder ? state.savedOrder.id : '');
    });
    els.btnGoDetail.addEventListener('click', () => {
      location.href = '/business/flow/order-detail.html?id=' + encodeURIComponent(state.savedOrder ? state.savedOrder.id : '');
    });
    els.destStations.addEventListener('click', e => {
      if (e.target.classList.contains('dest-opt')) validateDestLive();
    });
  }

  function init() {
    initSubject();       // F2：基础信息自动填充（含 E1 阻断 / TBD-01 降级提示）
    initApplyDate();     // 申请时间：默认当日，可改任意日期
    initMineOptions();
    initPortOptions();
    initWharfSection();  // 码头联动：按所选港口从港口管理带出码头清单
    initVesselType();
    initMineSS();
    initCategorySS();    // 品类下拉：矿山产品明细 category 同源（选矿山→选品类→过滤产品）
    initCargoSS();       // 货物名称下拉：矿山产品明细联动（按品类过滤，选中带出品位/粒度/水分）
    initPortSS();
    initDatePickers();   // 到港时间：Apple 风格日历弹层
    initDest();          // G4：目的地三级级联（含 BR-O11 客户库联动）
    initBlurValidation();
    bindEvents();
    initCustomerSection();     // 客户分配（编辑态）：增删行 + 差额摘要
    if (editId) loadForEdit(); // 编辑态回填（须在选项/级联初始化之后）
    refreshCoreSummary();
    refreshPlans();      // 智能方案闸门 + 通道组合（随输入自动刷新）
  }

  /* ==================== 编辑态回填（第①步统一实现） ==================== */
  // 将已有订单回填至表单；不覆盖未知字段，提交时按原单增量更新
  function loadForEdit() {
    const existing = data.getOrder(editId);
    if (!existing) {
      toast('订单不存在或已删除，请返回订单台账', 'error');
      return;
    }
    editingOrder = existing;
    document.title = '编辑订单 - 泓泽宜通 HongZe-SCMS';
    els.pageTitle.textContent = '编辑订单';
    els.pageSub.textContent = '订单编号 ' + editId + ' · 修改后保存将同步后续环节';
    // F3 编辑态提示：订单已进入②③④环节时，提醒上游字段修改将触发下游失效标记（与 F8 呼应）
    const editStageIdx = data.STATUS_ORDER.indexOf(existing.status);
    if (editStageIdx > data.STATUS_ORDER.indexOf('port')) {
      const meta = data.STATUS_META[existing.status];
      els.pageSub.textContent = '订单编号 ' + editId + ' · 当前状态「' + (meta ? meta.label : existing.status) +
        '」已进入后续环节，修改吨数/港口/目的地保存后，下游环节数据将标记为待核对';
    }
    if (els.btnSubmit) els.btnSubmit.textContent = '保存修改';

    // 基础字段
    els.mine.value = existing.mine || '';
    els.category.value = existing.category || '';
    els.cargoName.value = existing.cargoName || '';
    els.cargoQuality.value = existing.cargoQuality || '';
    els.tonnage.value = existing.cargoTotal != null ? existing.cargoTotal : '';
    els.price.value = existing.cargoPrice != null ? existing.cargoPrice : '';
    els.port.value = existing.destPort || '';
    els.vessel.value = existing.vessel || '';

    // 矿山产品联动（供品类/货物名称下拉过滤）
    if (existing.mine) {
      state.mineProducts = D.listMineProducts(existing.mine, state.hzMines);
      state.mineProductsFor = existing.mine;
    }
    // 码头
    state.wharfs = Array.isArray(existing.wharfs) ? existing.wharfs.slice() : [];
    syncWharfsToPort();

    // 时间（优先经日历组件写入，组件缺失则直写隐藏域）
    if (state.pickerArrival) state.pickerArrival.setValue(existing.loadingStart || '');
    else els.arrivalAtValue.value = existing.loadingStart || '';
    // 申请时间与提货三要素（团队新字段：随目的地一并落库）
    $('f-applyDate').value = existing.applyDate || '';

    // 目的地三级级联
    const d = existing.destination || {};
    state.dest = { station: d.station || '', yard: d.yard || '', steel: d.steel || '', auto: false };
    renderDest();
    // 提货三要素（随 destination jsonb 落库，编辑态回填）
    els.pickupTime.value = d.pickupTime || '';
    els.pickupPlan.value = d.pickupPlan || '';
    els.customsNode.value = d.customsNode || '';

    // 船舶静态信息（9 项）
    const vi = existing.vesselInfo || {};
    ['company', 'scale', 'route', 'runTime', 'seaPrice', 'cycleTime', 'shipper', 'consignee']
      .forEach(k => { const el = $('v-' + k); if (el) el.value = vi[k] || ''; });
    if (els.vesselType) els.vesselType.value = vi.type || '';

    // 客户分配（编辑态唯一入口，替代旧录入页的客户面板）
    els.custSection.hidden = false;
    state.custRows = (Array.isArray(existing.customers) && existing.customers.length)
      ? existing.customers.map(c => ({
        id: c.id || newCustRow().id,
        name: c.name || '',
        qty: Number(c.qty) || 0,
      }))
      : [newCustRow(d.steel || d.yard || '')];
    renderCustomerSection();
  }

  /* ==================== 客户分配（编辑态） ==================== */

  // 终端钢厂候选（目的地目录钢厂去重，来源与目的地级联同源）
  function custSteelOptions() {
    const out = [];
    (D.getDestCatalog() || []).forEach(s => {
      (s.yards || []).forEach(y => {
        (y.steels || []).forEach(n => { if (n && out.indexOf(n) < 0) out.push(n); });
      });
    });
    return out;
  }

  function newCustRow(name) {
    return {
      id: 'cust_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
      name: name || '',
      qty: 0,
    };
  }

  // 渲染客户分配行（各行动态绑定搜索下拉；输入不重渲染以免打断光标）
  function renderCustomerSection() {
    if (!els.custList) return;
    if (!state.custRows.length) state.custRows.push(newCustRow(''));
    els.custList.innerHTML = state.custRows.map((c, idx) =>
      '<div class="cust-row">' +
        '<div class="cust-head">' +
          '<span class="cust-idx">' + (idx + 1) + '</span>' +
          '<span class="cust-name">客户 ' + (idx + 1) + '</span>' +
          '<button type="button" class="cust-del" data-del-cust="' + esc(c.id) + '" title="删除该客户">✕</button>' +
        '</div>' +
        '<div class="fgrid cols-3">' +
          '<div class="field span-2">' +
            '<label class="field-label">终端钢厂</label>' +
            '<div class="ss">' +
              '<input class="field-input ss-input" data-cust-name="' + esc(c.id) + '" value="' + esc(c.name) + '" placeholder="选择钢厂或手动输入" autocomplete="off" />' +
              '<div class="ss-panel" data-ss-panel></div>' +
            '</div>' +
          '</div>' +
          '<div class="field">' +
            '<label class="field-label">销售数量（吨）</label>' +
            '<input class="field-input" type="number" data-cust-qty="' + esc(c.id) + '" value="' + (c.qty || '') + '" placeholder="如：35000" />' +
          '</div>' +
        '</div>' +
      '</div>').join('');

    const options = custSteelOptions();
    els.custList.querySelectorAll('[data-cust-name]').forEach(input => {
      setupSS(input, input.parentElement.querySelector('[data-ss-panel]'), {
        getOptions: () => options,
        onPick: v => updateCust(input.getAttribute('data-cust-name'), 'name', v),
        emptyText: '暂无钢厂目录，可手动输入',
      });
    });
    refreshCustSummary();
  }

  function findCust(cid) {
    return state.custRows.find(c => c.id === cid);
  }

  function updateCust(cid, f, v) {
    const row = findCust(cid);
    if (!row) return;
    row[f] = f === 'qty' ? (Number(v) || 0) : v;
    refreshCustSummary();
  }

  // 摘要：已分配吨数 + 与货物总量差额（信息性，不阻断保存）
  function refreshCustSummary() {
    if (!els.sumCust) return;
    const total = Number(els.tonnage.value) || 0;
    const sale = state.custRows.reduce((s, c) => s + (Number(c.qty) || 0), 0);
    const named = state.custRows.filter(c => (c.name || '').trim()).length;
    els.sumCust.textContent = named
      ? (named + ' 家 · ' + sale.toLocaleString('zh-CN') + ' 吨')
      : '未分配';

    const box = els.custDiff;
    if (!box) return;
    if (!(total > 0 && sale > 0)) { box.hidden = true; return; }
    const diff = total - sale;
    const ok = Math.abs(diff) <= total * 0.01; // 1% 容差内视为平衡
    box.hidden = false;
    box.className = 'cust-diff ' + (ok ? 'ok' : 'warn');
    box.textContent = '货物总量 ' + total.toLocaleString('zh-CN') + ' 吨 · 已分配 '
      + sale.toLocaleString('zh-CN') + ' 吨'
      + (diff === 0 ? ' · 已平衡' : ' · 差额 ' + Math.abs(diff).toLocaleString('zh-CN') + ' 吨');
  }

  // 客户分配事件（一次性绑定，行内输入走事件委托）
  function initCustomerSection() {
    if (els.btnAddCust) {
      els.btnAddCust.addEventListener('click', () => {
        state.custRows.push(newCustRow(''));
        renderCustomerSection();
      });
    }
    if (!els.custList) return;
    els.custList.addEventListener('click', e => {
      const del = e.target.closest('[data-del-cust]');
      if (!del) return;
      const i = state.custRows.findIndex(c => c.id === del.getAttribute('data-del-cust'));
      if (i >= 0) state.custRows.splice(i, 1);
      renderCustomerSection();
    });
    els.custList.addEventListener('input', e => {
      const nameInput = e.target.closest('[data-cust-name]');
      if (nameInput) updateCust(nameInput.getAttribute('data-cust-name'), 'name', nameInput.value);
      const qtyInput = e.target.closest('[data-cust-qty]');
      if (qtyInput) updateCust(qtyInput.getAttribute('data-cust-qty'), 'qty', qtyInput.value);
    });
  }

  // ===== 异步启动：待数据基座就绪后装载数据、绑定事件并渲染 =====
  // （导航高亮属纯 DOM 会话逻辑，保持顶层立即执行，不依赖数据基座）
  async function boot() {
    await HZDB.ready();
    init();
  }
  boot().catch(err => console.error('新建订单页初始化失败：', err));
})();
