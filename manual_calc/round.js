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
  // Only disjoint scopes can share a physical-capacity check. A two-cell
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

  function assess(c, {catalog,config,rounding}, minCount=0,maxCount=120,areaLimit=120) {
    const pool = catalog.filter(i => (!c.quality || i.rarity === +c.quality) &&
      (!c.category || i.type === +c.category) && global.CatalogTabs.matchesShape(i,c.shape));
    const bad = {note:'线索和目录不符，请核对',error:true};
    const known = c.count;
    if (!pool.length) return c.total != null ? {amount:c.total,note:'线索总价'} : bad;
    const min = Math.min(...pool.map(cells)), max = Math.max(...pool.map(cells));
    const cap = c.tiles ?? areaLimit;
    const low = Math.max(minCount,c.tiles == null ? 1 : Math.ceil(cap/max));
    const high = Math.min(maxCount,Math.floor(cap/min));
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
        if (n>=low && (mask & (1n << BigInt(cap)))) possible.push(n);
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

  const priceText = n => format(n/10000)+' 万';
  const epsilon = 1e-7;
  const sum = (a,f) => a.reduce((s,v)=>s+f(v),0);

  function prepare(c,m,context) {
    const b=global.Opening.bounds(m,c);
    const exactCount=b.exhaustive && b.count===b.maxCount;
    const scope={...c};
    if (exactCount) {
      scope.count ??= b.count;
      scope.tiles ??= b.tiles;
    }
    // A low-count solution cannot be real if its total is below the minimum
    // price of the collection outlines that must be in this clue.
    let lower=b.count, upper=b.exhaustive ? b.maxCount : 120;
    if (c.mean?.mode==='full') {
      const average=coins(c.mean);
      lower=Math.max(lower,Math.ceil(b.minimum/(average+.01)));
      if (b.exhaustive) upper=Math.min(upper,Math.floor(b.maximum/(average-.01)));
    }
    const areaLimit=120-(m?.tiles || 0)+b.maxTiles;
    let r=assess(scope,context,lower,upper,areaLimit);
    if (b.count>0 && b.count===b.maxCount && r.amount!=null && !r.estimated &&
        ((scope.count ?? r.n)===b.count || scope.tiles===b.tiles)) {
      const expected=global.Opening.condition(m,c,r.amount);
      if (expected===false) {
        // If the least-count option would consist exclusively of these lots,
        // and their shapes rule it out, try the next count before giving up.
        if (scope.count==null && scope.tiles==null && r.rows?.length>1) {
          r=assess(scope,context,b.count+1,upper,areaLimit);
        } else {
          r={error:true,note:'收藏轮廓拼不出这个金额，请核对'};
        }
      } else if (expected) {
        r.expected=expected;
        r.uncertain=false;
      }
    }
    const pool=context.catalog.filter(i=>global.Opening.matches(i,c));
    const ids=new Set(pool.map(i=>i.id));
    return {c,b,pool,ids,exactCount,...r};
  }

  // Mandatory overlap comes from the observed board and fully contained
  // scopes. For crossing text clues, take the smaller of the two estimates
  // of the intersection. Never deduct more than the new clue can contain.
  function shared(r,hit,closed,complete,config) {
    const fixed=hit.filter(e=>e.opening || e.source.pool.every(i=>r.ids.has(i.id)));
    const crossPool=r.pool.filter(i=>!complete || i.type!==1);
    const common=crossPool.filter(i=>closed.has(i.id));
    function bound(total,value,scale) {
      const observed=sum(hit,value);
      if (fixed.length===hit.length || total==null) return observed;
      const guaranteed=sum(fixed,value);
      const weight=i=>config.weights[i.id]*scale(i);
      const fraction=sum(common,weight)/sum(crossPool,weight) || 0;
      return Math.min(observed,guaranteed+Math.max(0,total-guaranteed)*fraction);
    }
    return {
      value:bound(r.amount,e=>e.value,i=>i.price),
      count:bound(r.c.count ?? r.n,e=>e.n,()=>1),
      tiles:bound(r.c.tiles,e=>e.n*cells(e.i),cells)
    };
  }

  // Value the union, not the sum of partition subtotals. Each entry carries
  // expected units AND money. A count consumes units; a price consumes money.
  // A complete collection snapshot closes that category to new estimates.
  function combine(m,clues,context) {
    const {catalog,config}=context;
    const inputs=[...clues].filter(c=>c.category!=='4');
    const base=m?.visible || 0;
    const rows=inputs.map(c=>prepare(c,m,context));
    const result={base,rows,net:0,amount:base,hasValue:!!m?.count};
    result.warning=global.Opening.conflict(m,inputs);
    if (result.warning) return result;
    const parts=new Map();
    for (const r of rows) {
      const part=partition(r.c);
      if (!parts.has(part)) parts.set(part,[]);
      parts.get(part).push(r);
    }
    for (const siblings of parts.values()) {
      // An uncoloured outline may fit more than one grade, but it cannot
      // release the same cells twice from the 120-cell capacity check.
      const sharedTiles=sum(m?.lots || [],g=>g.goods.some(i=>siblings.some(r=>r.ids.has(i.id)))
        ? g.w*g.h*g.places.length : 0);
      const direct=sum(siblings,r=>r.c.tiles ?? (r.c.count ?? (r.estimated ? 0 : r.n) ?? 0)*
        (r.pool.length ? Math.min(...r.pool.map(cells)) : 1));
      const extra=sum(siblings,r=>{
        const minArea=r.pool.length ? Math.min(...r.pool.map(cells)) : 1;
        const n=r.c.count ?? (r.estimated ? 0 : r.n) ?? 0;
        return Math.max(0,(r.c.tiles || 0)-r.b.maxTiles,(n-r.b.maxCount)*minArea);
      });
      const required=(m?.tiles || 0)+Math.max(extra,direct-sharedTiles);
      if (required>120) {
        result.warning='收藏与线索至少占 '+required+' 格，超过 120 格，请核对。';
        return result;
      }
    }

    const priced=rows.filter(r=>r.amount!=null && !r.error);
    const ledger=[], closed=new Set();
    if (m?.complete) for (const i of catalog) if (i.type===1) closed.add(i.id);
    for (const g of m?.lots || []) for (const i of g.goods) {
      const n=g.places.length*i.p;
      ledger.push({i,n,value:n*i.price,opening:true});
    }
    // Exact totals take precedence over subsets. Use a fixed order for
    // crossing scopes, independent of which screen was scanned first.
    const rank=r=>r.estimated ? 2 : r.c.category==='1' ? 0 : 1;
    priced.sort((a,b)=>rank(a)-rank(b) || b.ids.size-a.ids.size || key(a.c).localeCompare(key(b.c)));
    const included=[];
    for (const r of priced) {
      const {c,pool,ids,b}=r;
      const whole=!c.category && !c.quality && !c.shape;
      const prior=included.find(t=>pool.length && pool.every(i=>t.ids.has(i.id)));
      if (prior) {
        r.delta=0;
        r.explanation='已包含在「'+name(prior.c)+'」里';
        continue;
      }
      const hit=ledger.filter(e=>ids.has(e.i.id));
      const {value:overlap,count:seen,tiles:occupied}=shared(r,hit,closed,m?.complete,config);
      const fresh=pool.filter(i=>!closed.has(i.id));
      const measure=!r.estimated && (c.total!=null || c.mean?.mode==='full');
      const count=c.count ?? r.n;
      const sameLots=b.count>0 && b.count===b.maxCount &&
        (count===b.count || c.tiles===b.tiles) && hit.every(e=>e.opening);
      const from=hit.every(e=>e.opening) ? '收藏' : '已计部分';
      const model=global.CatalogTabs.modelDistribution(fresh,config);
      let units=0, delta=0;
      const replace=measure && (whole || c.category==='1' && (b.exhaustive || overlap>r.amount) || sameLots);
      if (replace) {
        // A measured total for the same lots supersedes their opening prior.
        // A downward correction is as meaningful as an upward one.
        delta=r.amount-overlap;
        if (r.expected && hit.every(e=>e.opening)) {
          for (const e of hit) {
            e.n=r.expected.get(e.i) || 0;
            e.value=e.n*e.i.price;
          }
        } else if (overlap>0) {
          for (const e of hit) e.value*=r.amount/overlap;
        }
        r.explanation=(whole ? '全箱金额覆盖已计部分' : '按线索更新收藏')+
          (overlap ? ' · 原计 '+priceText(overlap) : '');
      } else if (!model) {
        r.explanation=hit.length ? '已含在'+from+'中，不重复计入' : '没有新增物品';
      } else if (r.estimated) {
        const byTiles=c.count==null && c.tiles!=null;
        const deduct=byTiles ? occupied : seen;
        const amount=byTiles ? c.tiles : c.count;
        const unit=byTiles ? ' 格' : ' 件';
        const avgArea=sum(fresh,i=>cells(i)*model.probabilities.get(i.id));
        units=byTiles ? (deduct>epsilon ? Math.max(0,amount-deduct)/avgArea : r.n)
                      : Math.max(0,amount-deduct);
        // Jewellery can occupy a share of a mixed count. Leave its price at
        // zero rather than treating every such item as a non-jewellery item.
        const avg=sum(fresh,i=>i.type===4 ? 0 : i.price*model.probabilities.get(i.id));
        delta=units*avg;
        r.explanation=(deduct>epsilon ? '扣'+from+'约 '+format(Math.min(amount,deduct))+unit+' · ' : '')+
          (delta<epsilon ? '无新增' : '约 '+format(units)+' 件 × '+priceText(avg));
      } else {
        delta=Math.max(0,r.amount-overlap);
        units=count==null ? delta/model.mean : Math.max(0,count-seen);
        r.explanation=overlap>epsilon ? '原值 '+priceText(r.amount)+' − '+from+'约 '+
          priceText(Math.min(r.amount,overlap)) : r.note;
      }
      if (Math.abs(delta)<epsilon) delta=0;
      if (model && delta>0 && !replace) {
        const pricedPool=r.estimated ? fresh.filter(i=>i.type!==4) : fresh;
        const share=global.CatalogTabs.modelDistribution(pricedPool,config);
        for (const i of fresh) {
          const n=units*model.probabilities.get(i.id);
          const value=share ? delta*(share.probabilities.get(i.id)||0)*i.price/share.mean : 0;
          ledger.push({i,n,value,opening:false,source:r});
        }
      }
      for (const id of ids) closed.add(id);
      included.push(r);
      r.delta=delta;
      result.net+=delta;
      result.hasValue=true;
    }
    result.amount=base+result.net;
    result.unpriced=rows.length-priced.length;
    result.mixed=priced.some(r=>!r.c.category && r.pool.some(i=>i.type===4) && !r.estimated);
    return result;
  }

  function mount({workspace,money,catalog,config}, form, recall, clear) {
    const data = book();
    const panel = document.createElement('aside');
    panel.id = 'round-panel';
    panel.setAttribute('aria-label','本局汇总');
    panel.innerHTML = '<div class="round-head"><h2>本局汇总</h2><button type="button" data-round-clear>清空本局</button></div>'+
      '<section class="round-result" aria-live="polite" hidden>'+
        '<div><b>参考合计</b><strong data-round-amount></strong></div>'+
        '<div class="round-formula"><span>开局收藏<b data-round-base></b></span><span>线索净增<b data-round-net></b></span></div>'+
        '<small class="round-alert"></small></section>'+
      '<div class="round-body"></div><small class="round-note">珠宝留作心算。清空本局会保留结算记录。</small>';
    const summary = panel.querySelector('.round-result');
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
    const signed=v=>Math.abs(v)<epsilon ? '0 万' : (v>0 ? '＋' : '−')+priceText(Math.abs(v));
    function draw() {
      const result=combine(opening.current,data.groups.values(),{catalog,config,rounding:form.elements.rounding.value});
      const {base,net,rows,amount,warning}=result;
      const any=!!opening.current || rows.length>0;
      summary.hidden=!any;
      summary.classList.toggle('is-warning',!!warning);
      summary.querySelector('[data-round-amount]').textContent=warning ? '待核对' :
        result.hasValue ? '约 '+priceText(amount) : '等待金额';
      summary.querySelector('[data-round-base]').textContent=opening.current?.count ? priceText(base) : '未读到';
      summary.querySelector('[data-round-net]').textContent=warning ? '暂不合计' : signed(net);
      const tips=[];
      if (warning) tips.push(warning);
      else {
        if (result.unpriced) tips.push(result.unpriced+' 组待核对，暂未计入。');
        if (rows.some(r=>r.open && r.delta)) tips.push('多解暂取最少件数，可在下方改选。');
        if (result.mixed) tips.push('跨品类均价或总价可能已含珠宝，别重复加。');
      }
      summary.querySelector('.round-alert').textContent=tips.join(' ');
      body.replaceChildren();
      if (!rows.length) {
        add(body,'p',opening.current ? '等待新线索' : '等待收藏和文字线索','round-empty');
        add(body,'small',opening.current ? '打开「已有线索 → 记录」，读到的金额会自动扣重。' :
          '先露出棋盘，再打开「已有线索 → 记录」。也可以直接导入截图。');
        return;
      }
      const block=add(body,'section','','round-group');
      const header=add(block,'div','','round-total');
      add(header,'strong','扫描线索 · '+rows.length+' 组');
      add(header,'small','右侧为净增金额');
      for (const r of rows) {
          const {c} = r;
          const item = add(block,'article','','round-item');
          const line = add(item,'div','','round-line');
          add(line,'b',name(c),'mix-chip'+(c.quality ? ' grade-'+c.quality : ''));
          add(line,'strong',warning || r.delta==null ? '未计入' : signed(r.delta),
            r.delta<0 ? 'negative' : r.delta>0 ? 'positive' : 'muted');
          const remove = add(line,'button','×','round-remove');
          remove.title = '移除'+name(c)+'，本局自动识别忽略该组';
          remove.setAttribute('aria-label',remove.title);
          remove.onclick = () => {data.remove(c);draw();};
          const facts = [];
          if (c.count != null) facts.push(c.count+' 件');
          if (c.tiles != null) facts.push(c.tiles+' 格');
          if (c.total != null) facts.push('总价 '+money(c.total));
          if (c.mean) facts.push(c.mean.mode === 'full' ? '均价 '+format(coins(c.mean)) : c.mean.text);
          if (facts.length) add(item,'div',facts.join(' · '),'round-facts');
          const info=[r.explanation || r.note];
          if (c.mean && r.n && !r.estimated) {
            const source=r.exactCount ? '收藏' : r.open ? '最少' : c.pick ? '手选' : '按';
            if (r.explanation===r.note) info.length=0;
            info.unshift(source+' '+r.n+' 件'+(r.explanation?.startsWith('原值') ? '' : ' · '+money(r.amount)));
          }
          if (r.uncertain) info.push('组合待验证');
          add(item,'small',info.filter(Boolean).join(' · '),r.error || r.uncertain ? 'warn' : '');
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
  global.RoundSummary = {mount,book,partition,assess,totals,combine};
  if (typeof module !== 'undefined' && module.exports) module.exports = global.RoundSummary;
})(globalThis);
