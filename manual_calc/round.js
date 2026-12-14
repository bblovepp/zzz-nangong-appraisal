(function (global) {
  'use strict';

  const grades = ['Z 红','S 金','A 紫','B 蓝','C 绿'];
  const categories = ['音像文件','收藏纪念','战术装备','工业物资','珠宝饰品','日用服饰'];
  const key = c => [c.quality, c.category, c.shape].join('|');
  const coins = c => c.unit === 'wan' ? Math.round(Number(c.value)*1e6)/100 : Number(c.value);
  const cells = i => i.width*i.height;
  const format = value => value.toLocaleString('zh-CN',{maximumFractionDigits:2});
  function name(c) {
    const shape = c.shape.startsWith('a') ? c.shape.slice(1)+' 格' : c.shape.replace('x','×');
    return [grades[c.quality],categories[c.category],shape].filter(Boolean).join(' · ') || '全箱';
  }
  // Only siblings within a partition may be added. An undirected two-cell
  // group can contain both 1×2 and 2×1, so keep directional subgroups apart.
  function partition(c) {
    if ([c.quality,c.category,c.shape].filter(Boolean).length > 1) return '交叉条件 · '+name(c);
    if (c.quality) return '品质';
    if (c.category) return '品类';
    if (c.shape) return ['1x2','2x1','2x3','3x2','3x4','4x3'].includes(c.shape) ? '方向' : '占格';
    return '全箱';
  }

  function book() {
    const groups = new Map(), muted = new Set();
    function ingest(result, automatic) {
      const batch = new Set();
      let changed = false, newest = false;
      const entries = [...(result.candidates || []), ...(result.facts || [])];
      for (const c of entries) {
        if (!c.kind && result.latestIndex === null && result.candidates[0] === c) {
          // An unread upper row may be a correction to this older mean.
          // Keep it available for manual recall without changing a saved mean.
          if (groups.get(key(c))?.mean) continue;
        }
        const scope = key(c), metric = c.kind || 'mean', field = scope + '/' + metric;
        if (batch.has(field) || (automatic && muted.has(scope))) continue;
        batch.add(field);
        muted.delete(scope);
        const row = groups.get(scope) || {quality:c.quality,category:c.category,shape:c.shape};
        if (metric === 'mean') {
          const old = row.mean;
          if (old && (old.mode === 'full' && c.mode !== 'full' ||
                      (old.mode === c.mode && coins(old) === coins(c)))) continue;
          row.mean = c;
          if (c === result.candidates[result.latestIndex ?? 0]) newest = true;
        } else {
          if (row[metric] === c.value) continue;
          row[metric] = c.value;
        }
        delete row.pick;
        groups.set(scope,row);
        changed = true;
      }
      return {changed,newest};
    }
    return {groups,ingest,remove(row){groups.delete(key(row)); muted.add(key(row));},
      clear(){groups.clear(); muted.clear();}};
  }

  function assess(c, {catalog,config,rounding}) {
    const pool = catalog.filter(i => (!c.quality || i.rarity === +c.quality) &&
      (!c.category || i.type === +c.category) && global.CatalogTabs.matchesShape(i,c.shape));
    const bad = {note:'线索和目录不符，请核对',error:true};
    const known = c.count;
    if (!pool.length) return c.total != null ? {amount:c.total,note:'线索总价'} : bad;
    const min = Math.min(...pool.map(cells)), max = Math.max(...pool.map(cells));
    const cap = c.tiles ?? 120;
    const low = c.tiles == null ? 1 : Math.ceil(cap/max);
    const high = Math.floor(cap/min);
    if (known === 0 || cap === 0 || c.total === 0) {
      return (known || c.tiles || c.total || c.mean) ? bad : {amount:0,note:'未出现'};
    }
    if (low > high || (known != null && (known < low || known > high))) return bad;
    // A total tile clue is exact. Keep only item counts that can occupy
    // that many cells (sizes can skip several integers).
    const sizes = new Set(pool.map(cells));
    const possible = [];
    if (c.tiles != null) {
      let mask = 1n;
      for (let n=1;n<=high;n++) {
        let next = 0n;
        for (const size of sizes) next |= mask << BigInt(size);
        mask = next;
        if (mask & (1n << BigInt(cap))) possible.push(n);
      }
      if (!possible.length || (known != null && !possible.includes(known))) return bad;
    }
    if (c.total != null && c.mean?.mode !== 'full') return {amount:c.total,note:'线索总价'};
    if (c.mean?.mode === 'full') {
      const average = coins(c.mean);
      // Solve with integer totals, including the display rounding of a repeating decimal.
      const describe = possible.length && sizes.size > 1 && global.MeanCombinations.create(pool,cap);
      const rows = global.AvgEngine.solve({average,precision:2,rounding,
        minCount:known ?? low,maxCount:known ?? high,maxArea:cap,
        items:pool.map(i => ({p:i.price,a:cells(i)}))}).rows
        .filter(r => {
          if (c.total != null && r.total !== c.total) return false;
          if (possible.length && !possible.includes(r.count)) return false;
          if (!describe || !r.witness || r.witness.reduce((sum,i)=>sum+cells(pool[i]),0) === cap) return true;
          const mix = describe(r.witness,r.total,6000);
          if (mix.examples.some(e => e.areaMask & (1n << BigInt(cap)))) return true;
          if (mix.complete) return false;
          r.status = 'possible';
          return true;
        });
      if (!rows.length) return bad;
      const chosen = rows.find(r => r.count === c.pick) || rows[0];
      const open = rows.length > 1 && chosen.count !== c.pick;
      const note = c.total != null ? '线索总价' : known != null ? '均价 × 件数' :
        open ? '按最少件数' : rows.length > 1 ? '手选件数' : '反推 '+chosen.count+' 件';
      return {rows,amount:chosen.total,note,open,uncertain:chosen.status !== 'confirmed',n:chosen.count};
    }
    if (known == null && c.tiles == null) return {note:'需完整均价或件数'};
    const model = global.CatalogTabs.modelDistribution(pool,config);
    if (!model) return {note:'缺少参考权重'};
    const avgCells = c.quality && !c.category && !c.shape ? global.MeanCombinations.stats[c.quality].mean :
      pool.reduce((s,i) => s+cells(i)*model.probabilities.get(i.id),0);
    const n = known ?? possible.reduce((best,k)=>Math.abs(k-cap/avgCells)<Math.abs(best-cap/avgCells)?k:best);
    return {amount:Math.round(n*model.mean),estimated:true,n,
      note:(known == null ? '约 '+n+' 件 · ' : '')+'参考均价 '+format(model.mean)};
  }

  function totals(rows) {
    // Siblings here are disjoint. Their explicit constraints must fit one board.
    const required = rows.reduce((n,{c})=>{
      const shape=c?.shape || '';
      const area=shape.startsWith('a') ? +shape.slice(1) :
        shape ? shape.split('x').reduce((a,v)=>a*Number(v),1) : 1;
      return n+(c?.tiles ?? (c?.count || 0)*area);
    },0);
    if (required>120) return {conflict:true,required};
    const priced = rows.filter(r => r.amount != null);
    if (!priced.length) return null;
    return {amount:priced.reduce((s,r)=>s+r.amount,0),estimated:priced.some(r=>r.estimated),
      open:priced.some(r=>r.open),partial:priced.length !== rows.length,uncertain:priced.some(r=>r.uncertain)};
  }

  function mount({workspace,money,catalog,config}, form, recall, clear) {
    const data = book();
    const panel = document.createElement('aside');
    panel.id = 'round-panel';
    panel.setAttribute('aria-label','本局汇总');
    panel.innerHTML = '<div class="round-head"><h2>本局汇总</h2><button type="button" data-round-clear>清空本局</button></div>'+
      '<div class="round-body"></div><small class="round-note">各栏可能包含同一件货，分栏小计。清空会暂停自动识别并清掉最近三条，不影响结算记录。</small>';
    workspace.append(panel);
    const scroll = panel.querySelector('.round-body');
    const opening = global.Opening.mount(scroll,{catalog,config});
    const body = add(scroll,'div','','round-clues');
    panel.querySelector('[data-round-clear]').onclick = clear;
    function add(parent,tag,text,cls) {
      const node = document.createElement(tag);
      if (cls) node.className = cls;
      node.textContent = text;
      parent.append(node);
      return node;
    }
    function amount(r) {
      if (r.estimated) return '约 '+format(r.amount/10000)+' 万';
      return (r.open ? '≥ ' : '') + money(r.amount);
    }
    function draw() {
      const sections = new Map();
      opening.check(data.groups.values());
      body.replaceChildren();
      if (!data.groups.size) {
        add(body,'p','等待文字线索','round-empty');
        add(body,'small','开局先让完整棋盘露出，再打开「已有线索 → 记录」读均价和件数。');
        return;
      }
      for (const c of data.groups.values()) {
        const group = partition(c);
        if (!sections.has(group)) sections.set(group,[]);
        const r = assess(c,{catalog,config,rounding:form.elements.rounding.value});
        sections.get(group).push({c,...r});
      }
      for (const [group,rows] of sections) {
        const block = add(body,'section','','round-group');
        const sum = totals(rows);
        const title = add(block,'div','','round-total');
        add(title,'strong',group+(sum?.partial ? ' · 部分' : '小计'));
        add(title,'strong',sum && !sum.conflict ? amount(sum) : '待核对');
        if (sum?.conflict) add(block,'small','该栏线索至少占 '+sum.required+' 格，已超过 120 格，暂不合计。','warn');
        if (sum?.estimated && sum.open) add(block,'small','含参考价，均价有多解时按最少件数计。');
        if (sum?.uncertain) add(block,'small','有组合尚未验证，小计仅供参考。','warn');
        for (const r of rows) {
          const {c} = r;
          const item = add(block,'article','','round-item');
          const line = add(item,'div','','round-line');
          add(line,'b',name(c),'mix-chip'+(c.quality ? ' grade-'+c.quality : ''));
          if (r.amount != null) add(line,'strong',amount(r));
          const remove = add(line,'button','×','round-remove');
          remove.title = '移除'+name(c)+'，本局自动识别忽略该组';
          remove.setAttribute('aria-label',remove.title);
          remove.onclick = () => {data.remove(c);draw();};
          const facts = [];
          if (c.count != null) facts.push(c.count+' 件');
          if (c.tiles != null) facts.push(c.tiles+' 格');
          if (c.total != null && r.error) facts.push('总价 '+money(c.total));
          if (c.mean) facts.push(c.mean.mode === 'full' ? '均价 '+format(coins(c.mean)) : c.mean.text);
          if (facts.length) add(item,'div',facts.join(' · '),'round-facts');
          add(item,'small',r.note+(r.uncertain ? ' · 组合待验证' : ''),r.error ? 'warn' : '');
          if (c.mean) {
            const actions = add(item,'div','','round-actions');
            if (r.rows?.length > 1) {
              const select = add(actions,'select','');
              select.setAttribute('aria-label',name(c)+'候选件数');
              select.add(new Option('最少 '+r.rows[0].count+' 件 · '+r.rows.length+' 种',''));
              for (const row of r.rows) select.add(new Option(row.count+' 件 · '+money(row.total),row.count));
              select.value = c.pick && r.rows.some(row=>row.count===c.pick) ? String(c.pick) : '';
              select.onchange = () => {c.pick = +select.value || undefined;draw();};
            }
            add(actions,'button','反推').onclick = () => recall(c,r);
          }
        }
      }
    }
    draw();
    form.elements.rounding.addEventListener('change',draw);
    form.closest('#pane-mean').addEventListener('settlements-updated',draw);
    return {panel,reset(){data.clear();opening.reset();draw();scroll.scrollTop=0;}, ingest(result,automatic) {
      const update = data.ingest(result,automatic);
      if (opening.ingest(result.board)) update.changed=true;
      if (update.changed) draw();
      return update;
    }};
  }
  global.RoundSummary = {mount,book,partition,assess,totals};
  if (typeof module !== 'undefined' && module.exports) module.exports = global.RoundSummary;
})(globalThis);
