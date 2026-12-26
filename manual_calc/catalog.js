(function (global) {
  "use strict";

  const types = ["音像文件", "收藏纪念", "战术装备", "工业物资", "珠宝饰品", "日用服饰"];
  const rarities = ["Z 红", "S 金", "A 紫", "B 蓝", "C 绿"];
  const outlines = [
    ["1x1", "单格"], ["2x1", "横两格"], ["1x2", "竖两格"],
    ["2x2", "方四格"], ["3x2", "横六格"], ["2x3", "竖六格"],
    ["3x3", "方九格"], ["4x3", "横十二格"], ["3x4", "竖十二格"]
  ];
  const areas = [
    ["1x1", "单格"], ["a2", "两格"], ["2x2", "方四格"],
    ["a6", "六格"], ["3x3", "方九格"], ["a12", "十二格"]
  ];
  const collectionQualities = [["", "未定色"], ["2", "A 紫"], ["1", "S 金"], ["0", "Z 红"]];

  function nameOf(item) {
    if (item.name) return item.name.trim();
    const named = item.candidates.find(candidate => candidate.gameId === item.confirmed);
    if (named) return named.name.trim();
    if (item.candidates.length === 1) return item.candidates[0].name.trim();
    return item.candidates.map(candidate => candidate.name.trim()).join(" / ") + "（同价候选）";
  }

  function formatOutline(key) {
    if (key.startsWith("a")) return key.slice(1) + " 格（横竖合计）";
    return key.replace("x", "×");
  }

  function matchesShape(item, shape) {
    if (!shape) return true;
    if (shape.startsWith("a")) return item.width * item.height === Number(shape.slice(1));
    return shape === item.width + "x" + item.height;
  }

  const percent = new Intl.NumberFormat("zh-CN", {style: "percent", maximumFractionDigits: 2});

  // Each weight includes its grade's share. Condition on the entire filtered set once.
  function modelDistribution(items, config) {
    const probabilities = new Map();
    let totalWeight = 0, weightedPrice = 0;
    for (const item of items) {
      const weight = config.weights[item.id];
      if (!Number.isFinite(weight) || weight < 0) return null;
      probabilities.set(item.id, weight);
      totalWeight += weight;
      weightedPrice += item.price * weight;
    }
    if (!(totalWeight > 0)) return null;
    for (const [id, weight] of probabilities) probabilities.set(id, weight / totalWeight);
    return {probabilities, mean: items.length === 1 ? items[0].price : weightedPrice / totalWeight};
  }

  function formatProbability(distribution, item) {
    if (!distribution) return "—";
    const probability = distribution.probabilities.get(item.id);
    return probability > 0 && probability < 0.0001 ? "<0.01%" : percent.format(probability);
  }

  function summarize(items, mean) {
    const goods = items.map(item => ({
      id: item.id, name: nameOf(item), price: item.price, width: item.width, height: item.height
    }));
    const prices = goods.map(item => item.price);
    const low = items.length ? Math.min(...prices) : null;
    const high = items.length ? Math.max(...prices) : null;
    const hasMean = goods.length > 0 && Number.isFinite(mean);
    const nearest = hasMean ? Math.min(...prices.map(price => Math.abs(price - mean))) : Infinity;
    // Allow for rounding in the sums of weighted prices and weights.
    const tolerance = Number.EPSILON * Math.max(1, high) * goods.length * 4;
    const meanItems = hasMean ? goods.filter(item => Math.abs(item.price - mean) <= nearest + tolerance) : [];
    return {
      count: items.length, mean, low, high, meanItems, meanIsExact: nearest <= tolerance,
      minItems: goods.filter(item => item.price === low), maxItems: goods.filter(item => item.price === high)
    };
  }

  function element(parent, tag, text, className) {
    const node = document.createElement(tag);
    if (text !== undefined) node.textContent = text;
    if (className) node.className = className;
    parent.appendChild(node);
    return node;
  }

  function addItemArt(parent, item, src, className) {
    const icon = element(parent, "img", undefined, className + " item-art");
    icon.alt = "";
    icon.width = 85;
    icon.height = 96;
    const cells = item.width * item.height;
    const height = Math.round(32 + 16 * (Math.sqrt(cells) - 1));
    icon.style.setProperty("--art-height", height + "px");
    icon.src = src;
    return icon;
  }

  function addDimensions(parent, item) {
    const label = element(parent, "span", item.width + "×" + item.height, "item-dimensions");
    label.style.setProperty("--cells-wide", item.width);
    label.style.setProperty("--cells-tall", item.height);
  }

  function addItemIdentity(parent, item, iconUrl) {
    const identity = element(parent, "span", undefined, "item-identity");
    addItemArt(identity, item, iconUrl(item.id), "icon catalog-icon").loading = "lazy";
    element(identity, "span", nameOf(item));
  }

  function button(parent, text, action, primary) {
    const node = element(parent, "button", text, primary ? "primary" : "");
    node.type = "button";
    node.addEventListener("click", action);
    return node;
  }

  function selectField(parent, label, options) {
    const wrapper = element(parent, "label", label);
    const select = element(wrapper, "select");
    for (const [value, text] of options) select.add(new Option(text, value));
    return select;
  }

  function table(parent, headers) {
    const container = element(parent, "div", undefined, "table-wrap");
    const tab = element(container, "table");
    const row = element(element(tab, "thead"), "tr");
    for (const header of headers) element(row, "th", header).scope = "col";
    return element(tab, "tbody");
  }

  function shapeTab(host, context) {
    const {catalog, config, showSummary, money, iconUrl} = context;
    element(host, "h2", "收藏轮廓均价");
    element(host, "p", "单件均价按富豪场样本估算。选择轮廓可查看各品质的价格。", "hint");
    const controls = element(host, "div", undefined, "fields");
    const coverage = selectField(controls, "轮廓信息", [["outline", "知道横竖"], ["area", "只知道占几格"]]);
    const quality = selectField(controls, "已知品质", collectionQualities);
    const body = table(host, ["收藏轮廓", "最低价", "参考均价", "最高价", "最高价货物"]);
    const detail = element(host, "section", undefined, "catalog-detail");
    let selected = "1x2";
    const stats = new Map();
    const meanText = value => value === null ? "—" : money(Math.round(value / 100) * 100);
    function addPeakCell(row, items) {
      const cell = element(row, "td");
      for (const item of items) addItemIdentity(cell, item, iconUrl);
    }
    const shapeLabel = key => {
      const named = [...outlines, ...areas].find(([id]) => id === key);
      return key.startsWith("a") ? formatOutline(key) : named[1] + " " + formatOutline(key);
    };

    function getStats(shape, rarity) {
      const key = shape + "/" + rarity;
      if (!stats.has(key)) {
        const items = catalog.filter(item => item.type === 1 && matchesShape(item, shape) &&
          (rarity === null || item.rarity === rarity));
        const distribution = modelDistribution(items, config);
        stats.set(key, {items, distribution, summary: summarize(items, distribution && distribution.mean)});
      }
      return stats.get(key);
    }

    function renderDetail() {
      detail.textContent = "";
      element(detail, "h3", shapeLabel(selected) + " · 亮色后怎么改估");
      const initial = getStats(selected, null).summary;
      const detailBody = table(detail, ["品质", "最低价", "参考均价", "最高价", "最高价货物", "较未定色 / 件"]);
      for (const [value, label] of collectionQualities) {
        const rarity = value === "" ? null : Number(value);
        const values = getStats(selected, rarity).summary;
        const row = element(detailBody, "tr");
        element(row, "th", label).scope = "row";
        if (!values.count) {
          const cell = element(row, "td", "目录无此品质", "hint");
          cell.colSpan = 5;
          continue;
        }
        element(row, "td", money(values.low));
        element(row, "td", meanText(values.mean), "price");
        element(row, "td", money(values.high));
        addPeakCell(row, values.maxItems);
        const delta = values.mean !== null && initial.mean !== null ? values.mean - initial.mean : null;
        element(row, "td", rarity === null || delta === null ? "—" : (delta < 0 ? "−" : "+") + meanText(Math.abs(delta)));
      }
      const current = getStats(selected, quality.value === "" ? null : Number(quality.value));
      showSummary("shapes", Object.assign({}, current.summary, {
        title: "收藏轮廓价格", context: "收藏纪念 · " + shapeLabel(selected) + " · " + quality.selectedOptions[0].text,
        method: "富豪场样本估算 · " + config.asOf
      }));
      if (current.items.length) {
        const details = element(detail, "details");
        element(details, "summary", "查看当前品质的 " + current.items.length + " 个候选");
        const names = element(details, "ul", undefined, "catalog-candidates");
        for (const candidate of [...current.items].sort((a, b) => a.price - b.price)) {
          element(names, "li", nameOf(candidate) + " · " + money(candidate.price) + " · " + formatProbability(current.distribution, candidate));
        }
      }
    }

    function render() {
      const shapes = coverage.value === "outline" ? outlines : areas;
      if (!shapes.some(([key]) => key === selected)) {
        selected = coverage.value === "outline" ? "1x2" : "a2";
      }
      const rarity = quality.value === "" ? null : Number(quality.value);
      body.textContent = "";
      for (const [key] of shapes) {
        const values = getStats(key, rarity).summary;
        const row = element(body, "tr");
        const pick = button(element(row, "th"), shapeLabel(key), () => {
          selected = key;
          render();
          detail.scrollIntoView({block: "nearest"});
        });
        pick.setAttribute("aria-label", "比较" + shapeLabel(key) + "各品质");
        pick.setAttribute("aria-pressed", String(selected === key));
        if (!values.count) {
          const cell = element(row, "td", "目录无此品质", "hint");
          cell.colSpan = 4;
          continue;
        }
        element(row, "td", money(values.low));
        element(row, "td", meanText(values.mean), "price");
        element(row, "td", money(values.high));
        addPeakCell(row, values.maxItems);
      }
      renderDetail();
    }
    coverage.addEventListener("change", render);
    quality.addEventListener("change", render);
    render();
  }

  function catalogTab(host, context) {
    const {catalog, config, money, iconUrl, showSummary} = context;
    element(host, "h2", "物品查价");
    const controls = element(host, "div", undefined, "fields");
    const search = element(element(controls, "label", "物品名称"), "input");
    search.type = "search";
    search.placeholder = "例如 紫金土、辉瓷、布摆件";
    const quality = selectField(controls, "品质", [["", "全部品质"], ...rarities.map((r, i) => [i, r])]);
    const type = selectField(controls, "品类", [["", "全部品类"], ...types.map((t, i) => [i, t])]);
    const shape = selectField(controls, "轮廓", [["", "全部形状"], ...outlines.map(([s, n]) => [s, n + " " + formatOutline(s)]),
      ["a2", "两格 · 横竖均可"], ["a6", "六格 · 横竖均可"], ["a12", "十二格 · 横竖均可"]]);
    const sort = selectField(controls, "排序", [["high", "价格从高到低"], ["low", "价格从低到高"], ["probability", "概率从高到低"], ["name", "按名称"]]);
    const toolbar = element(host, "div", undefined, "controls");
    const summary = element(toolbar, "span", undefined, "hint");
    summary.setAttribute("aria-live", "polite");
    let page = 0;
    const pageSize = 24;
    const previous = button(toolbar, "上一页", () => {page--; render();});
    const next = button(toolbar, "下一页", () => {page++; render();});
    const body = table(host, ["物品", "品质 / 品类", "轮廓", "单价", "估计概率"]);
    const names = new Map(catalog.map(item => [item.id, nameOf(item)]));
    let removePunctuation;
    try {
      const separators = new RegExp("[\\s\\p{P}\\u200b]+", "gu");
      removePunctuation = text => text.replace(separators, "");
    } catch (error) {
      // Early Android WebViews support ICU collation but lack Unicode regex properties.
      const collator = new Intl.Collator("zh-CN", {ignorePunctuation:true});
      removePunctuation = text => Array.from(text.replace(/[\s\u200b]+/g, ""))
        .filter(character => collator.compare(character, "") !== 0).join("");
    }
    const norm = text => removePunctuation(text.normalize("NFKC").toLowerCase());
    const filteredName = new Map(catalog.map(item => [item.id, norm(names.get(item.id))]));

    function render() {
      const keyword = norm(search.value);
      const matches = catalog.filter(item =>
        filteredName.get(item.id).includes(keyword) &&
        (quality.value === "" || Number(quality.value) === item.rarity) &&
        (type.value === "" || Number(type.value) === item.type) && matchesShape(item, shape.value)
      );
      const labels = [quality, type, shape].filter(select => select.value !== "").map(select => select.selectedOptions[0].text);
      if (keyword) labels.push("名称含「" + search.value.trim() + "」");
      const distribution = modelDistribution(matches, config);
      const data = Object.assign(summarize(matches, distribution && distribution.mean), {
        title: "筛选结果价格", context: labels.join(" · ") || "全部物品",
        method: "富豪场样本估算 · " + config.asOf,
        catalogMean: matches.length ? matches.reduce((sum, item) => sum + item.price, 0) / matches.length : null
      });
      showSummary("items", data);
      matches.sort((a, b) => {
        if (sort.value === "probability" && distribution) {
          const difference = distribution.probabilities.get(b.id) - distribution.probabilities.get(a.id);
          if (difference) return difference;
        }
        if ((sort.value === "high" || sort.value === "low") && a.price !== b.price) {
          return sort.value === "high" ? b.price - a.price : a.price - b.price;
        }
        return names.get(a.id).localeCompare(names.get(b.id), "zh-CN") || a.id.localeCompare(b.id);
      });
      const pages = Math.ceil(matches.length / pageSize);
      page = Math.max(0, Math.min(page, pages - 1));
      summary.textContent = matches.length ? matches.length + " 款 · 第 " + (page + 1) + " / " + pages + " 页" : "没有匹配的物品";
      previous.disabled = page <= 0;
      next.disabled = page + 1 >= pages;
      body.textContent = "";
      if (!matches.length) {
        const cell = element(element(body, "tr"), "td", "试试较短的名称，或放宽品质、品类和轮廓条件。", "hint");
        cell.colSpan = 5;
        return;
      }
      for (const item of matches.slice(page * pageSize, (page + 1) * pageSize)) {
        const row = element(body, "tr");
        const nameCell = element(row, "th");
        nameCell.scope = "row";
        addItemIdentity(nameCell, item, iconUrl);
        element(row, "td", rarities[item.rarity] + " · " + types[item.type]);
        addDimensions(element(row, "td"), item);
        element(row, "td", money(item.price), "price");
        element(row, "td", formatProbability(distribution, item), "price");
      }
    }
    function restart() {page = 0; render();}
    search.addEventListener("input", restart);
    for (const control of [quality, type, shape, sort]) control.addEventListener("change", restart);
    render();
  }

  global.CatalogTabs = {
    addItemArt, addDimensions, matchesShape, modelDistribution, types, rarities, outlines,
    mount(shapesHost, itemsHost, context) {
      shapesHost.textContent = "";
      itemsHost.textContent = "";
      shapeTab(shapesHost, context);
      catalogTab(itemsHost, context);
    }
  };
})(typeof globalThis === "undefined" ? window : globalThis);
