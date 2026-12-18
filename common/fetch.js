// ===== 公共导航栏加载脚本 =====
// 用法：
//   1. 页面侧边栏中放置容器：<div id="navbar"></div>
//   2. 引入本脚本：<script src="/common/fetch.js"></script>
// 加载完成后：
//   - 绑定二级菜单展开/收起、选中态高亮等通用交互
//   - 统一导航路由：点击菜单跳转到 NAV_ROUTES 中配置的页面
//   - 未配置路由的菜单派发 "navbar:navigate" 事件（detail.path），由页面自行处理
// 注意：fetch 不支持 file:// 协议，请通过本地服务器（如 http://localhost:8000）访问

(function () {
  'use strict';

  // 菜单路径 → 页面地址（根绝对路径，适配任意子目录页面）
  // 港口管理指向 ports/（真功能模块）；其余带序号模块由门户页承接
  const NAV_ROUTES = {
    '首页': '/index.html',
    '大屏指挥': '/screen/command.html',
    '客户管理': '/customers/customers.html',
    '订单管理': '/business/flow/order-new.html',
    '价格指数管理 / 汽运价格指数': '/price-index/truck.html',
    '价格指数管理 / 火运价格指数': '/price-index/rail.html',
    '价格指数管理 / 铁矿石价格指数': '/price-index/iron-ore.html',
    // 「业务管理」为下拉触发按钮（has-children 仅展开/收起），不配置一级路由，
    // 由三个子项各自路由到对应页面，父按钮不具备独立停留态界面
    '业务管理 / 订单台账': '/business/orders.html',
    '业务管理 / 执行跟踪': '/business/tracking.html',
    '财务管理 / 结算管理': '/business/settlement.html',
    '财务管理 / 财务数据分析': '/analytics/analytics.html',
    '矿山管理': '/mine/mine.html',
    '海运管理': '/ocean/ocean.html',
    '港口管理': '/ports/ports.html',
    '铁路供应商管理': '/railway/railway.html',
    '中转站点管理': '/transfer/transfer.html',
    '仓储管理': '/warehouse/warehouse.html',
    '仓储管理 / 库存管理': '/warehouse/warehouse.html',
    '仓储管理 / 进销存台账': '/warehouse/io.html',
    '仓储管理 / 保税报关': '/warehouse/customs.html',
    '仓储管理 / 供应商列表': '/warehouse/suppliers.html',
    '汽运车队': '/fleet/fleet.html',
    '钢厂管理': '/steel/steel.html',
    // 财务管理：四个子项共用单页，按 tab 参数定位页签（带 query 便于每次点击都重新定位）
    '财务管理 / 应收结算': '/finance/finance.html?tab=receivable',
    '财务管理 / 应付结算': '/finance/finance.html?tab=payable',
    '财务管理 / 发票管理': '/finance/finance.html?tab=invoice',
    '财务管理 / 收付款与对账': '/finance/finance.html?tab=payment',
    // 资金与成本核算为独立报表页（资金收支 + 成本费用 + 利润总额）
    '财务管理 / 资金与成本核算': '/finance/reports.html',
    '合同管理 / 数据看板': '/contracts/dashboard.html',
    '合同管理 / 合同台账': '/contracts/contracts.html',
    '合同管理 / 合同模板': '/contracts/templates.html',
    '运输调度管理': '/transport/transport.html',
    '运输调度管理 / 调度看板': '/transport/transport.html',
    '运输调度管理 / 车次实时进度': '/transport/progress.html',
    '运输调度管理 / 信息录入': '/transport/transport-entry.html',
    '运输调度管理 / 调度数据分析': '/analytics/dispatch.html'
  };

  // 当前页面路径规范化（兼容本地服务器的无后缀 clean URL）
  function currentPage() {
    let p = location.pathname;
    if (p.charAt(p.length - 1) === '/') p += 'index.html';
    if (p.indexOf('.', p.lastIndexOf('/')) === -1) p += '.html';
    return p;
  }

  // ===== 导航组展开状态记忆（会话级）=====
  // 跳转/刷新后保持用户展开的菜单组，避免其他组自动折叠
  const SS_NAV_OPEN = 'hz_nav_open_groups';

  function getOpenGroups() {
    try {
      const v = JSON.parse(sessionStorage.getItem(SS_NAV_OPEN));
      return v && typeof v === 'object' ? v : {};
    } catch (e) {
      return {};
    }
  }

  function setOpenGroup(key, open) {
    const state = getOpenGroups();
    if (open) state[key] = true;
    else delete state[key];
    try {
      sessionStorage.setItem(SS_NAV_OPEN, JSON.stringify(state));
    } catch (e) { /* 存储不可用时忽略 */ }
  }

  // ===== 侧边栏收起 / 展开（AI 软件式；状态记忆 localStorage 持久化）=====
  const LS_SB_COLLAPSED = 'hz_sidebar_collapsed';

  // 同步侧边栏辅助状态：品牌区 title、收起态一级导航的悬停提示
  function applySidebarChrome(sidebar) {
    const collapsed = sidebar.classList.contains('collapsed');
    const brand = sidebar.querySelector('.brand');
    if (brand) brand.title = collapsed ? '展开侧边栏' : '收起侧边栏';
    sidebar.querySelectorAll('.nav-item .label').forEach(label => {
      const item = label.closest('.nav-item');
      if (!item) return;
      if (collapsed) {
        const text = label.textContent.trim();
        if (text) item.title = text;
      } else {
        item.removeAttribute('title');
      }
    });
  }

  function setSidebarCollapsed(sidebar, collapsed) {
    sidebar.classList.toggle('collapsed', collapsed);
    try {
      localStorage.setItem(LS_SB_COLLAPSED, collapsed ? '1' : '0');
    } catch (e) { /* 存储不可用时忽略 */ }
    applySidebarChrome(sidebar);
  }

  // 品牌区即开关：点击 / 回车 / 空格切换收起态（无需单独按钮，各页面零改动）
  function initSidebarCollapse() {
    const sidebar = document.querySelector('.sidebar');
    if (!sidebar || sidebar.dataset.sbInit === '1') return;
    sidebar.dataset.sbInit = '1';

    const brand = sidebar.querySelector('.brand');
    const brandName = sidebar.querySelector('.brand-name');
    if (brand && brandName) {
      // 收起态品牌字标：取系统名称首字
      if (!sidebar.querySelector('.brand-mark')) {
        const mark = document.createElement('div');
        mark.className = 'brand-mark';
        mark.textContent = (brandName.textContent.trim() || 'HZ').charAt(0);
        brand.appendChild(mark);
      }
      // 折叠方向指示箭头（收起态隐藏，由 CSS 控制）
      if (!sidebar.querySelector('.brand-chev')) {
        const chev = document.createElement('span');
        chev.className = 'brand-chev';
        chev.setAttribute('aria-hidden', 'true');
        chev.innerHTML = '<svg viewBox="0 0 24 24"><path d="M14.5 5l-7 7 7 7"/></svg>';
        brand.appendChild(chev);
      }
      brand.classList.add('brand-toggle');
      brand.setAttribute('role', 'button');
      brand.setAttribute('tabindex', '0');
      const toggle = () => setSidebarCollapsed(sidebar, !sidebar.classList.contains('collapsed'));
      brand.addEventListener('click', toggle);
      brand.addEventListener('keydown', e => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          toggle();
        }
      });
    }

    // 恢复上次收起状态
    let collapsed = false;
    try {
      collapsed = localStorage.getItem(LS_SB_COLLAPSED) === '1';
    } catch (e) { /* 存储不可用时忽略 */ }
    if (collapsed) sidebar.classList.add('collapsed');
    applySidebarChrome(sidebar);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initSidebarCollapse, { once: true });
  } else {
    initSidebarCollapse();
  }

  // ===== 按角色裁剪导航（客户端仅保留 首页 / 订单管理 / 运输调度管理）=====
  // 角色来源：common/auth-guard.js 校验通过后写入 window.HZAuth 并派发 hz:auth-ready
  // 注意：这里只做菜单可见性，访问控制以 auth-guard.js 的页面白名单 + 后端会话校验为准
  const CLIENT_NAV_ALLOW = ['首页', '订单管理', '运输调度管理'];

  function navLabel(node) {
    const el = node.matches('.nav-group')
      ? node.querySelector('.nav-item .label')
      : node.querySelector('.label');
    return el ? el.textContent.trim() : '';
  }

  function applyRoleNav() {
    const nav = document.querySelector('.nav');
    const user = window.HZAuth && window.HZAuth.user;
    if (!nav || !user) return;
    // 只处理 .nav 的一级子项（.nav-item / .nav-group），组内子菜单随父项显示
    Array.prototype.forEach.call(nav.children, node => {
      if (!node.matches('.nav-item, .nav-group')) return;
      const label = navLabel(node);
      if (!label) return;
      const hide = user.role !== 'ops' && CLIENT_NAV_ALLOW.indexOf(label) === -1;
      node.style.display = hide ? 'none' : '';
      if (hide) node.dataset.roleHidden = '1';
      else delete node.dataset.roleHidden;
    });
  }

  document.addEventListener('hz:auth-ready', applyRoleNav);

  function loadNavbar() {
    const container = document.getElementById('navbar');
    if (!container) return;

    fetch('/common/navbar.html')
      .then(res => {
        if (!res.ok) throw new Error('HTTP ' + res.status);
        return res.text();
      })
      .then(html => {
        container.innerHTML = html;
        bindNavbar();
        applyRoleNav();   // 角色已就绪时立即裁剪菜单（客户端只见三项）
        const sb = document.querySelector('.sidebar');
        if (sb) applySidebarChrome(sb);
        document.dispatchEvent(new CustomEvent('navbar:loaded'));
      })
      .catch(err => {
        console.error('[fetch.js] 导航栏加载失败：', err);
        container.innerHTML =
          '<div style="padding:16px;color:#F53F3F;font-size:14px;">导航栏加载失败，请通过本地服务器访问页面</div>';
      });
  }

  // ===== 导航通用交互绑定 =====
  function bindNavbar() {
    const container = document.getElementById('navbar');

    // 恢复各导航组的展开状态（跳转/刷新后不丢失）
    const openState = getOpenGroups();
    container.querySelectorAll('.nav-group').forEach(group => {
      const parent = group.querySelector('.nav-item.has-children');
      const label = parent && parent.querySelector('.label');
      const key = label ? label.textContent.trim() : '';
      if (key && openState[key]) group.classList.add('open');
    });

    // 二级菜单展开/收起（状态记忆；收起态点击分组 → 先展开侧边栏再展开该组）
    container.querySelectorAll('.nav-group > .nav-item.has-children').forEach(parent => {
      parent.addEventListener('click', () => {
        const group = parent.closest('.nav-group');
        const label = parent.querySelector('.label');
        const key = label ? label.textContent.trim() : '';
        const sidebar = document.querySelector('.sidebar');
        if (sidebar && sidebar.classList.contains('collapsed')) {
          setSidebarCollapsed(sidebar, false);
          if (!group.classList.contains('open')) {
            group.classList.add('open');
            setOpenGroup(key, true);
          }
          return;
        }
        const open = group.classList.toggle('open');
        setOpenGroup(key, open);
      });
    });

    // 点击选中态 + 路由跳转
    container.querySelectorAll('.nav-item:not(.has-children), .nav-sub-item').forEach(item => {
      item.addEventListener('click', e => {
        // 统一拦截 <a href> 默认导航：菜单跳转全部走 JS 路由，
        // 避免「href 默认导航 + location.href 赋值」双重导航产生 net::ERR_ABORTED
        e.preventDefault();
        container.querySelectorAll('.nav-item.active, .nav-sub-item.active')
          .forEach(el => el.classList.remove('active'));
        item.classList.add('active');

        const path = item.dataset.path || item.querySelector('.label').textContent;

        // 有路由的菜单：跳转对应页面（已在目标页时仅同步选中态）
        const route = NAV_ROUTES[path];
        if (route) {
          if (currentPage() !== route) {
            location.href = route;
          }
          return;
        }

        // 无路由的菜单：派发事件由页面自行处理（如 index 占位切换）
        document.dispatchEvent(new CustomEvent('navbar:navigate', { detail: { path } }));
      });
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', loadNavbar);
  } else {
    loadNavbar();
  }
})();
