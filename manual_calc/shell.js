'use strict';
(() => {
  const {catalog, config, icons} = globalThis.AuctionData;
  const id = name => document.getElementById(name);
  const exactFormat = new Intl.NumberFormat('zh-CN', {maximumFractionDigits: 4});
  const meanFormat = new Intl.NumberFormat('zh-CN', {maximumFractionDigits: 2});
  const money = value => exactFormat.format(value / 10000) + ' 万';
  const meanPrice = value => Number.isFinite(value) ? meanFormat.format(value / 10000) + ' 万' : '暂无权重';
  const summary = id('summary');
  const workspace = id('workspace');
  const compact = window.matchMedia('(max-width: 760px)');
  const summaries = new Map();
  let page = 'mean';

  function append(parent, tag, text, className) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    parent.appendChild(node);
    return node;
  }

  function placeSummary() {
    const controls = compact.matches && page !== 'mean' && id('pane-' + page).querySelector('.fields');
    if (controls) {
      if (controls.nextElementSibling !== summary) controls.after(summary);
    } else if (summary.parentElement !== workspace) {
      workspace.appendChild(summary);
    }
  }

  function addGoods(parent, items, showItemPrice = false) {
    const list = append(parent, 'ul', undefined, 'summary-goods');
    for (const item of items) {
      const li = append(list, 'li');
      CatalogTabs.addItemArt(li, item, icons[item.id], 'summary-icon');
      const caption = append(li, 'div', undefined, 'goods-caption');
      append(caption, 'span', item.name);
      if (showItemPrice) append(caption, 'small', '标价 ' + money(item.price), 'item-price');
      const dimensions = append(caption, 'small');
      CatalogTabs.addDimensions(dimensions, item);
      dimensions.append(' · ' + (item.width * item.height) + ' 格');
    }
  }

  function addExtreme(parent, title, price, items) {
    const section = append(parent, 'section', undefined, 'summary-price');
    append(section, 'h3', title);
    append(section, 'strong', money(price));
    addGoods(section, items);
  }

  function drawSummary() {
    const data = summaries.get(page);
    summary.hidden = !data;
    const showRound = page === 'mean' && !!round;
    if (round) round.panel.hidden = !showRound;
    workspace.classList.toggle('has-round', showRound);
    workspace.classList.toggle('full', !data && !showRound);
    placeSummary();
    if (!data) return;
    const panel = document.createDocumentFragment();
    append(panel, 'h2', data.title);
    append(panel, 'p', data.context + ' · ' + data.count + ' 款', 'summary-context');
    if (data.count) {
      const block = append(panel, 'section', undefined, 'summary-price');
      append(block, 'h3', page === 'items' ? '单件期望均价' : '单件参考均价');
      append(block, 'strong', meanPrice(data.mean));
      append(block, 'small', data.method);
      if (Number.isFinite(data.catalogMean)) {
        append(block, 'small', '目录等权均价 ' + meanPrice(data.catalogMean));
      }
      if (data.meanItems.length) {
        const meanLabel = page === 'items' ? '期望价' : '均价';
        append(block, 'h4', (data.meanIsExact ? '标价等于' : '标价最接近') + meanLabel);
        addGoods(block, data.meanItems, true);
      }
      addExtreme(panel, '最高价', data.high, data.maxItems);
      addExtreme(panel, '最低价', data.low, data.minItems);
    } else {
      append(panel, 'p', '当前筛选没有匹配物品。', 'summary-empty');
    }
    summary.textContent = '';
    summary.appendChild(panel);
  }

  function showSummary(view, data) {
    summaries.set(view, data);
    if (view === page) drawSummary();
  }

  function displayPage(which) {
    if (page === 'mean' && which !== page) round?.pause();
    page = which;
    for (const tab of document.querySelectorAll('[data-tab]')) {
      const chosen = which === tab.dataset.tab;
      tab.setAttribute('aria-pressed', String(chosen));
      id('pane-' + tab.dataset.tab).hidden = !chosen;
    }
    drawSummary();
    window.scrollTo(0, 0);
  }

  const meanHost = id('pane-mean');
  const compute = MeanTab.mount(meanHost, {catalog, money, icons});
  const round = window.MeanOCR?.mount(meanHost, compute, {catalog, config, money, workspace});
  Settlements.mount(id('pane-results'), meanHost, money);
  CatalogTabs.mount(id('pane-shapes'), id('pane-items'), {catalog, config, money, iconUrl: key => icons[key] || '', showSummary});
  for (const tab of document.querySelectorAll('[data-tab]')) {
    tab.addEventListener('click', () => displayPage(tab.dataset.tab));
  }
  if (compact.addEventListener) compact.addEventListener('change', placeSummary);
  else compact.addListener(placeSummary);
  displayPage(page);
})();
