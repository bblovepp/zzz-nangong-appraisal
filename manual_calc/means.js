(function (global) {
  'use strict';

  const qualities = ['Z 红','S 金','A 紫','B 蓝','C 绿'];
  const types = ['音像文件','收藏纪念','战术装备','工业物资','珠宝饰品','日用服饰'];
  const shapes = [
    ['1x1','单格 1×1'],['a2','两格（横竖均可）'],['2x1','横两格 2×1'],
    ['1x2','竖两格 1×2'],['2x2','方四格 2×2'],['a6','六格（横竖均可）'],
    ['3x2','横六格 3×2'],['2x3','竖六格 2×3'],['3x3','方九格 3×3'],
    ['a12','十二格（横竖均可）'],['4x3','横十二格 4×3'],['3x4','竖十二格 3×4']
  ];
  function element(parent, tag, text, className) {
    const node = document.createElement(tag);
    if (text !== undefined) node.textContent = text;
    if (className) node.className = className;
    parent.append(node);
    return node;
  }
  function choices(select, entries) {
    for (const [value,label] of entries) select.add(new Option(label,String(value)));
  }
  function selected(select) { return select.value === '' ? null : Number(select.value); }
  function coinValue(raw, unit) {
    let text = raw.trim().normalize('NFKC');
    if (text.endsWith('万')) {text = text.slice(0,-1).trim(); unit = 'wan';}
    if (text.length > 32 || !/^(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/.test(text)) {
      throw new Error('请填写完整均价，例如 128,812.50 原币或 12.88125 万。');
    }
    const [whole,fraction = ''] = text.replace(/,/g,'').split('.');
    const shift = unit === 'wan' ? 4 : 0;
    const left = whole + fraction.padEnd(shift,'0').slice(0,shift);
    const right = fraction.slice(shift).replace(/0+$/,'');
    return left + (right ? '.' + right : '');
  }
  const mixLabels = {rarity:'品质',type:'品类',shape:'轮廓',price:'单价'};
  const shapeNames = new Map(shapes.map(([key,name]) => [key.replace('x','×'),name.split(' ')[0]]));

  function mount(host,{catalog,money,icons}) {
    host.innerHTML = [
      '<form class="mean-form" novalidate>',
      '<div class="fields">',
      '<label>记下的信息<select name="mode"><option value="fraction">均价的小数部分</option><option value="lastDigit">只记得最后一位</option><option value="full">完整单件均价</option></select></label>',
      '<label><span data-input-label>小数部分</span><input name="value" type="text" inputmode="decimal" autocomplete="off" placeholder="例如 .50"></label>',
      '<label data-unit hidden>输入单位<select name="unit"><option value="coin">原币</option><option value="wan">万原币</option></select></label>',
      '</div><p class="hint" data-hint></p>',
      '<div class="fields">',
      '<label>品质<select name="quality"></select></label>',
      '<label>品类<select name="category"></select></label>',
      '<label>该组轮廓<select name="shape"></select></label>',
      '</div>',
      '<div class="fields">',
      '<label>至少几件<input name="least" type="number" min="1" max="120" step="1" placeholder="1"></label>',
      '<label>最多几件<input name="most" type="number" min="1" max="120" step="1" placeholder="120"></label>',
      '<label>本组最多占格<input name="area" type="number" min="1" max="120" step="1" placeholder="120"></label>',
      '</div>',
      '<details><summary>均价的显示方式</summary><div class="fields">',
      '<label>原币均价精度<select name="precision"><option value="2">两位小数</option><option value="1">一位小数</option><option value="0">整数</option></select></label>',
      '<label>末位处理<select name="rounding"><option value="nearest">就近舍入</option><option value="truncate">直接截断</option></select></label>',
      '</div><p class="hint">默认按原币保留两位，恰在半个末位时两侧都保留。线索须覆盖所选组中的每一件货。</p>',
      '</details>',
      '<div class="controls"><button type="submit" class="primary">反推件数与货值</button>',
      '<button type="button" data-example>试算紫货</button></div></form>',
      '<div class="tile-stats"><strong>平均占格</strong><span class="tile-chips"></span>',
      '<span class="tile-unit"></span></div>',
      '<div class="results" data-results aria-live="polite"></div>'
    ].join('');
    const form = host.querySelector('form'), controls = form.elements;
    const input = controls.namedItem('value'), results = host.querySelector('[data-results]');
    const get = name => controls.namedItem(name);
    const mode = get('mode'), quality = get('quality'), category = get('category'), shape = get('shape');
    const precision = get('precision');
    choices(quality,[['','全部品质'],...qualities.map((v,i)=>[i,v])]);
    choices(category,[['','全部品类'],...types.map((v,i)=>[i,v])]);
    choices(shape,[['','全部形状'],...shapes]);
    quality.value = '2';
    const averages = host.querySelector('.tile-chips');
    const {stats} = global.MeanCombinations;
    const source = document.querySelector('[data-tile-source]');
    const {asOf,qualityCounts,qualityBoards,itemBoards,itemCount,alpha} = global.AuctionData.config;
    const total = qualityCounts.reduce((a,b) => a+b,0);
    document.querySelector('[data-quality-source]').textContent =
      '核对于 ' + asOf + '。12 月 6 至 8 日、12 至 17 日合计 ' + qualityBoards + ' 盘富豪场共 ' + total + ' 件，按件统计各品质占比。' +
      qualityCounts.map((n,i) => qualities[i] + ' ' + (100*n/total).toFixed(2) + '%').join('，') +
      '。样本包含不同角色，单件占比与一局至少出一件的概率不同。';
    document.querySelector('[data-item-source]').textContent =
      '同品质内按另 ' + itemBoards + ' 盘的 ' + itemCount + ' 件匹配记录估算。品类、宽高和标价相同的物品共用一组频次，组内各款平分。每组加 ' +
      alpha + ' 次，给未观测到的款式保留小概率。两件方向与图鉴不符的物品只计入占格。';
    const badges = stats.map((_,i) => {
      const badge = element(averages,'span',undefined,'mix-chip grade-' + i);
      element(badge,'span',qualities[i],'grade-name');
      badge.append(document.createTextNode(''));
      return badge;
    });
    function refreshStats() {
      const {countAll,meanAll,boardCount} = global.MeanCombinations;
      source.textContent = '每件平均占格按同品质总格数除以总件数计算。' +
        stats.map(({count,tiles},i) => qualities[i] + ' ' + count + ' 件占 ' + tiles + ' 格').join('，') +
        '。共 ' + countAll + ' 件，平均 ' + meanAll.toFixed(2) + ' 格。';
      host.querySelector('.tile-unit').textContent = '格 / 件 · 富豪场 ' + boardCount + ' 盘';
      stats.forEach(({mean,count,tiles},i) => {
        badges[i].lastChild.textContent = ' ' + mean.toFixed(2);
        badges[i].title = count + ' 件共占 ' + tiles + ' 格';
      });
    }
    refreshStats();
    host.addEventListener('settlements-updated',() => {refreshStats(); compute();});
    let timer;
    const cache = {key:'',data:null};
    let observed=[], catalogueKey='';
    function updateMode() {
      badges.forEach((badge,i) => badge.classList.toggle('selected-grade',selected(quality) === i));
      const full = mode.value === 'full', last = mode.value === 'lastDigit';
      const places = Number(precision.value);
      host.querySelector('[data-unit]').hidden = !full;
      precision.options[2].disabled = !full;
      if (!full && places === 0) precision.value = '2';
      host.querySelector('[data-input-label]').textContent = full ? '平均单件价值' : last ? '小数最后一位' : '小数部分';
      input.placeholder = full ? '例如 128,812.50' : last ? '例如 5' : '例如 .50';
      const hint = full ? '输入完整的平均单件价值。若线索按格计价，分母是占用格数。'
        : last ? (precision.value === '2' ? '两位显示时，输入 5 会匹配 .05、.15、.25 … .95。' : '一位显示时，输入 5 会匹配 .5。')
        : precision.value === '2' ? '输入 .50 或 50 都按 .50 查询，输入 .5 也按 .50 查询。尾数能筛件数，完整均价能进一步锁定总价。'
        : '输入 .5 或 5 都按一位小数 .5 查询。';
      host.querySelector('[data-hint]').textContent = hint;
    }
    function integer(name, fallback) {
      const el = get(name);
      if (el.validity.badInput) throw new Error('请填写 1～120 的整数件数或格数。');
      return el.value === '' ? fallback : Number(el.value);
    }
    function textRange(low,high) {
      return low === high ? money(low) : money(low) + ' ～ ' + money(high);
    }
    function mixText(kind, key, count) {
      if (kind === 'rarity') return count + qualities[key].slice(-1);
      if (kind === 'shape') return (shapeNames.get(key) || key) + '×' + count;
      const label = kind === 'type' ? types[key] : money(key);
      return label + '×' + count;
    }
    function areaText(sample, complete) {
      if (!complete) return '示例占 ' + sample.area + ' 格';
      return (sample.min === sample.max ? sample.min : sample.min + '～' + sample.max) + ' 格';
    }
    function showMix(parent, sample, kind, complete) {
      const group = element(parent,'span',undefined,'mix-group');
      for (const [key,count] of sample.mix) {
        element(group,'span',mixText(kind,key,count),kind === 'rarity' ? 'mix-chip grade-' + key : 'mix-chip');
      }
      element(group,'span',areaText(sample,complete),'mix-area');
    }
    function drawGoods(host, sample, total, count) {
      host.textContent = '';
      element(host,'div','本例 ' + count + ' 件 · 占 ' + sample.area + ' 格 · 合计 ' + money(total) +
        ' · 每格约 ' + money(total / sample.area),'mix-total');
      const list = element(host,'ul',undefined,'mix-goods');
      for (const [item,quantity] of sample.goods) {
        const line = element(list,'li');
        global.CatalogTabs.addItemArt(line,item,icons[item.id],'mix-icon');
        const caption = element(line,'div',undefined,'goods-caption');
        element(caption,'strong',item.name + (quantity > 1 ? ' ×' + quantity : ''));
        const profile = element(caption,'small');
        element(profile,'span',qualities[item.rarity],'grade-' + item.rarity);
        profile.append(' · ' + types[item.type] + ' · ');
        global.CatalogTabs.addDimensions(profile,item);
        element(caption,'small',money(item.price) + (quantity > 1 ? ' × ' + quantity + ' = ' + money(item.price * quantity) : ''),'item-price');
      }
    }
    function showDetails(parent, {kind,examples,complete,total,label}, count) {
      const box = element(parent,'div',undefined,'mix-panel');
      const title = element(box,'div',undefined,'mix-title');
      element(title,'strong',label + mixLabels[kind] + '搭配' + (complete ? ' · 共 ' : ' · 示例 ') + examples.length + ' 种');
      const body = element(box,'div');
      if (examples.length > 1) {
        const select = element(title,'select');
        select.setAttribute('aria-label','切换' + label + mixLabels[kind] + '搭配');
        choices(select,examples.map((sample,i) => [i,(i+1) + '. ' +
          sample.mix.map(([key,n]) => mixText(kind,key,n)).join(' + ') + '　' + areaText(sample,complete)]));
        select.addEventListener('change',() => drawGoods(body,examples[select.selectedIndex],total,count));
      } else showMix(title,examples[0],kind,complete);
      drawGoods(body,examples[0],total,count);
    }
    function summarizeMix(parent, data) {
      const {kind,examples,complete,label} = data;
      const line = element(parent,'span',undefined,'mix-line');
      if (label) element(line,'b',label,'mix-bound');
      const limit = label ? 1 : 2;
      for (const [i,sample] of examples.slice(0,limit).entries()) {
        if (i) element(line,'span','或','mix-or');
        showMix(line,sample,kind,complete);
      }
      if (examples.length > limit) element(line,'span',(complete ? '共 ' : '已找到 ') + examples.length + ' 种','mix-more');
      const first = examples[0];
      const head = first.goods.slice(0,label ? 1 : 3).map(([item,n]) =>
        item.name + ' ' + money(item.price) + (n > 1 ? '×' + n : '')).join(' ＋ ');
      const preview = (examples.length > 1 ? '首组示例' : '示例') + '　' + head +
        (first.goods.length > (label ? 1 : 3) ? ' 等' : '');
      const note = element(label ? line : parent,'span',undefined,'mix-preview');
      if (complete && examples.length > 1 && kind === 'rarity') {
        const common = first.mix.filter(([key,n]) =>
          examples.every(e => e.mix.some(([k,c]) => k === key && c === n)));
        if (common.length) element(note,'b','均含 ' + common.map(([k,n]) => mixText(kind,k,n)).join(' ') + '　');
      }
      note.append(preview);
    }
    function drawArea(cell, estimate) {
      const {lo,hi,method,exact,baseline} = estimate;
      const amount = (lo === hi ? lo : lo + '～' + hi) + ' 格';
      if (baseline !== undefined) {
        element(cell,'strong',baseline > hi ? '需 ≤ ' + hi + ' 格' : '需 ≥ ' + lo + ' 格');
        element(cell,'small','均值约 ' + baseline + ' 格','tile-method warn');
      } else {
        element(cell,'strong',(exact ? '' : '约 ') + amount);
        element(cell,'small',method,'tile-method');
      }
    }
    function combinationCell(cell, row, describe, index, live) {
      if (live && !live.rows.some(r=>r.count===row.n && row.lo===r.total)) {
        element(cell,'span','与本局件数或占格不符','muted');
        return;
      }
      const example=live?.example(row.n,row.lo);
      if (live && !example) {
        element(cell,'span','只反推出金额，尚未找到符合已见轮廓的示例','muted');
        return;
      }
      if (!row.verified && !example) {
        element(cell,'span','外界限 · 暂未核实物品组合','muted');
        return;
      }
      const range = row.lo !== row.hi;
      const budget = index < 4 ? 80000 : 5000;
      const groups = [{label:range ? '下限' : '',total:row.lo,...(example || describe(row.lowWitness,row.lo,budget))}];
      if (range) groups.push({label:'上限',total:row.hi,...describe(row.highWitness,row.hi,budget)});
      const first = groups[0];
      if (!range && row.n > 1 && first.complete && first.peakLow === first.peakHigh) {
        element(cell.previousElementSibling,'small','最贵一件 ' + money(first.peakHigh),'mix-peak');
      }
      const details = element(cell,'details',undefined,'mix-details');
      const summary = element(details,'summary');
      element(summary,'span',live ? '按已见轮廓' : range ? '上下限可拼出' : '可拼出','mix-state');
      const overview = element(summary,'span',undefined,'mix-overview');
      for (const group of groups) summarizeMix(overview,group);
      element(summary,'span','明细','mix-link');
      details.addEventListener('toggle',() => {
        if (!details.open || details.querySelector('.mix-panel')) return;
        for (const group of groups) showDetails(details,group,row.n);
      });
      return range ? undefined : first;
    }
    function compute() {
      clearTimeout(timer);
      updateMode(); results.textContent = '';
      if (!input.value.trim()) return;
      try {
        const scope = {rarity:selected(quality),type:selected(category),shape:shape.value || null};
        const scopeLabel = [quality,category,shape].filter(s=>s.value!=='')
          .map(s=>s.selectedOptions[0].textContent).join(' · ') || '全箱';
        const pool = catalog.filter(i=>(scope.rarity===null || i.rarity===scope.rarity) &&
          (scope.type===null || i.type===scope.type) &&
          (!scope.shape || scope.shape===i.width+'x'+i.height || scope.shape==='a'+(i.width*i.height)));
        if (!pool.length) throw new Error('3.4 目录没有同时满足这些筛选条件的物品。');
        const args = {precision:+precision.value,rounding:get('rounding').value,
          minCount:integer('least',1),maxCount:integer('most',120),maxArea:integer('area',120)};
        const full = mode.value==='full';
        const value = full ? coinValue(input.value,get('unit').value) : input.value.trim();
        const key = JSON.stringify([scope,args,mode.value,value]);
        if (key !== cache.key) {
          args.items = pool.map(i=>({p:i.price,a:i.width*i.height}));
          let output;
          if (full) {
            const solved = global.AvgEngine.solve(Object.assign({average:value}, args));
            output = {description:'均价 '+Number(value).toLocaleString('zh-CN',{maximumFractionDigits:2})+' 原币',
              rows:solved.rows.map(r=>({n:r.count,lo:r.total,hi:r.total,verified:r.status==='confirmed',lowWitness:r.witness}))};
          } else output = global.AvgEngine.solveTail(Object.assign({mode:mode.value,tail:value}, args));
          cache.key=key; cache.data=output;
        }
        const {description}=cache.data;
        const matched=full && scope.type===null && scope.rarity===null && scope.shape &&
          observed.find(e=>e.shape===scope.shape && e.average===Number(value));
        const live=matched && key!==catalogueKey ? matched : null;
        const rows=live ? cache.data.rows.filter(row=>live.rows.some(r=>r.count===row.n && r.total===row.lo && row.lo===row.hi)) :
          cache.data.rows;
        if (matched) {
          const line=element(results,'div',undefined,'live-row');
          element(line,'b',live ? '本局已见 '+live.seen+' 件该轮廓' : '仅按目录试算，未核对本局');
          const toggle=element(line,'button',live ? '查看纯目录试算' : '按本局轮廓反推','plain-link');
          toggle.type='button';
          toggle.onclick=()=>{catalogueKey=live ? key : '';compute();};
        }
        if (!rows.length) {
          element(results,'p','当前价格、件数和占格条件下没有匹配项。请核对线索范围和小数精度。','hint');
          return;
        }
        const counts = [...new Set(rows.map(r=>r.n))];
        const low = Math.min(...rows.map(r=>r.lo)), high = Math.max(...rows.map(r=>r.hi));
        const heading = counts.length<=8 ? counts.join('、')+' 件' : counts.length+' 种候选件数';
        const title = element(results,'h3',undefined,'mean-heading');
        element(title,'span',heading);
        element(title,'span',textRange(low,high));
        const remarks = [scopeLabel+'，'+description+'。'];
        if (!full && low!==high) remarks.push('补上均价整数部分，可以继续缩小货值范围。');
        if (rows.some(r=>!r.verified)) remarks.push('标为“外界限”的行仅通过必要条件，收紧件数或占格可继续排除。');
        if (rows.some(r=>r.lo!==r.hi)) remarks.push('范围列出两端，中间金额仍需符合目录价格。');
        if (live) remarks.push('示例保留已见轮廓，仅展示一种凑价方式。未揭晓的物品仍是候选，不会额外计入棋盘。');
        else if (rows.some(r=>r.verified)) remarks.push('点开看物品明细。示例仅按目录凑价，不代表本局识别结果。');
        element(results,'p',remarks.join(''),'hint');

        const describe = global.MeanCombinations.create(pool,args.maxArea);
        const estimate = global.MeanCombinations.areaEstimator(pool,args.maxArea);
        const scroller = element(results,'div',undefined,'table-wrap mean-scroll');
        const table = element(scroller,'table',undefined,'mean-table'), header = element(element(table,'thead'),'tr');
        if (rows.some(r => r.lo !== r.hi)) table.classList.add('has-ranges');
        ['可能件数','预计占格','这组货值',live ? '结合本局轮廓的组合示例' : '目录组合 · 占格与物品示例'].forEach(title=>element(header,'th',title).scope='col');
        const body = element(table,'tbody');
        const fragment=document.createDocumentFragment();
        for (const [index,row] of rows.entries()) {
          const tr=element(fragment,'tr');
          element(tr,'td',row.n+' 件');
          const areaCell = element(tr,'td',undefined,'tile-estimate');
          element(tr,'td',textRange(row.lo,row.hi));
          const group = combinationCell(element(tr,'td'),row,describe,index,live);
          drawArea(areaCell,estimate(row.n,group));
        }
        body.append(fragment);
      } catch(e) {element(results,'p',e.message,'hint');}
    }
    form.addEventListener('submit',event=>{event.preventDefault();compute();});
    form.addEventListener('input',()=>{
      clearTimeout(timer); results.textContent = '';
      updateMode();
      timer=setTimeout(compute,140);
    });
    form.addEventListener('change',compute);
    host.querySelector('[data-example]').addEventListener('click',()=>{
      form.reset();quality.value='2';mode.value='full';input.value='128,812.50';
      get('least').value='6';get('most').value='14';compute();
    });
    compute.updateExamples=examples=>{
      const changed=[...observed,...examples].some(e=>e.shape===shape.value);
      observed=examples;
      if (!observed.length) catalogueKey='';
      if (changed && mode.value==='full' && !quality.value && !category.value && input.value.trim()) compute();
    };
    updateMode();
    return compute;
  }
  global.MeanTab = {mount};
})(typeof globalThis === 'undefined' ? window : globalThis);
