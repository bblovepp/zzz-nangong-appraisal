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

  // Keep full outlines separate from the three most recent price messages.
  // A shop card counts only once awarded. A journal entry is stronger than
  // a board inference; either can be corrected by the user for this game.
  function revealLog() {
    const confirmed=new Map(), inferred=new Map(), manual=new Map(), labels=new Map();
    const seen=new Map(), waves=new Map();
    let round=0, previous=0, before=new Map();
    const location=i=>[i.row,i.col,i.w,i.h].join('/');
    const has=t=>manual.get(t) ?? (confirmed.has(t) || inferred.has(t));
    function source(t) {
      if (manual.has(t)) return '手动';
      return confirmed.get(t) || (inferred.has(t) ? '第 '+inferred.get(t)+' 回合推断' : '');
    }
    function observe(board) {
      if (!board?.items?.length || board.covered) return;
      const n=board.round;
      const early=[1,2,3].includes(n);
      if (early && n<round) return;
      const solids=board.items.filter(i=>!i.partial && i.w && i.h);
      if (!solids.length) return;
      if (early && n!==round) {
        previous=round;
        round=n;
        before=new Map(seen);
      }
      for (const i of solids) {
        const key=location(i);
        if (i.kind!=null) {
          // A later new rectangle invalidates an inference, never a manual
          // setting or an explicit reveal. A higher-quality reread does not.
          if (!seen.has(key)) {
            for (const [turn,kind] of waves) {
              if (kind!==i.kind || (turn===n && board.beforePurchase)) continue;
              waves.delete(turn);
              inferred.delete(kind);
            }
          }
          seen.set(key,i.kind);
        } else if (!seen.has(key)) seen.set(key,null);
      }
      // Ye Shunguang reveals different whole categories on turns 1–3.
      // Require a transition and a corroborating previous wave or record.
      // Never mark a category just because several items are visible.
      if (!early || (n>1 && (!board.beforePurchase || previous!==n-1))) return;
      const batch=solids.filter(i=>!before.has(location(i)));
      if (batch.length<3 || batch.some(i=>i.kind==null || i.rarity==null || i.item_id)) return;
      const type=batch[0].kind;
      if (batch.some(i=>i.kind!==type) || new Set(batch.map(i=>i.rarity)).size<2 ||
          board.items.some(i=>i.partial && i.kind===type)) return;
      if (n===1) {
        waves.set(1,type);
        return;
      }
      const prior=waves.get(previous);
      const existing=new Set(before.values());
      if (existing.has(type) || !existing.size) return;
      const supported=prior!=null && prior!==type && existing.has(prior);
      if (!supported && ![...confirmed.keys()].some(t=>existing.has(t))) return;
      if (supported && !confirmed.has(prior)) inferred.set(prior,previous);
      if (!confirmed.has(type)) inferred.set(type,n);
      waves.set(n,type);
    }
    function ingest(result) {
      const state=()=>categories.map((_,t)=>source(t)+(labels.has(t)?'+':'')).join('|');
      const old=state();
      for (const id of result.identified || []) {
        const t=Number(id);
        if (/^[0-5]$/.test(String(id)) && !labels.has(t)) labels.set(t,true);
      }
      for (const [ids,label] of [[result.board?.revealed,'已购线索'],[result.revealed,'线索记录']]) {
        for (const id of ids || []) {
          if (!/^[0-5]$/.test(String(id))) continue;
          const t=Number(id);
          if (!confirmed.has(t)) confirmed.set(t,label);
          inferred.delete(t);
        }
      }
      observe(result.board);
      return state()!==old;
    }
    return {ingest,source,
      get types(){return categories.map((_,t)=>t).filter(has);},
      get identified(){return [...labels.keys()].filter(t=>labels.get(t));},
      hasLabels:t=>labels.has(t),
      setLabels(t,active){if (labels.has(t)) labels.set(t,active);},
      inferred:t=>!manual.has(t) && inferred.has(t),
      set:(t,value)=>manual.set(t,value),
      manual:t=>manual.has(t),
      clear(){
        confirmed.clear();inferred.clear();manual.clear();labels.clear();
        seen.clear();waves.clear();before.clear();round=previous=0;
      }};
  }

  function book() {
    const groups = new Map(), muted = new Set(), outlines=revealLog(), events=new Map();
    const eventKey=e=>e.kind+'/'+e.value;
    function observeEvents(result,automatic) {
      let changed=false;
      for (const e of result.boardEvents || []) {
        const k=eventKey(e);
        if (events.has(k) || (automatic && muted.has(k))) continue;
        muted.delete(k);
        events.set(k,{...e});
        changed=true;
      }
      // A reveal of the highest item's outline alone gives no colour.
      // Only infer it from a subsequent fully accounted-for board, before
      // new grey outlines appear. A later stronger observation wins.
      const top=events.get('highestOutline/1'), board=result.board;
      if (top && board?.items?.length && !board.covered) {
        const solid=board.items.filter(i=>!i.partial && i.w && i.h);
        const best=Math.min(...solid.map(i=>i.rarity ?? Infinity));
        if (top.grade!=null && board.items.some(i=>i.rarity!=null && i.rarity<top.grade)) {
          delete top.grade;
          changed=true;
        }
        if (top.grade==null && best<Infinity &&
            board.items.every(i=>i.rarity!=null && i.rarity>=best)) {
          const seen=new Set(board.emptyCells);
          for (const i of board.items) for (let y=0;y<(i.h || 1);y++)
            for (let x=0;x<(i.w || 1);x++) seen.add(12*(i.row+y)+i.col+x);
          if (seen.size===120) {top.grade=best;changed=true;}
        }
      }
      return changed;
    }
    function ingest(result, automatic) {
      const batch = new Set();
      let changed=outlines.ingest(result), newest=false;
      if (observeEvents(result,automatic)) changed=true;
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
    return {groups,ingest,get events(){return [...events.values()];},
      removeEvent(e){events.delete(eventKey(e));muted.add(eventKey(e));},
      remove(row){groups.delete(key(row)); muted.add(key(row));},
      get revealed(){return outlines.types;},
      get identified(){return outlines.identified;},
      hasLabels:outlines.hasLabels,setLabels:outlines.setLabels,
      setRevealed:outlines.set,manual:outlines.manual,
      revealSource:outlines.source,inferred:outlines.inferred,
      clear(){groups.clear(); events.clear(); muted.clear(); outlines.clear();}};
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

  // The tracker keeps one mark per position and removes it as soon as
  // a real rectangle covers it. Only still-unresolved marks reach this step.
  function marked(h,c) {
    return !c.shape && (!c.category || h.kind===+c.category) &&
      (!c.quality || h.rarity===+c.quality);
  }
  function marksIn(m,c) {
    return m?.universal ? (m.hints || []).filter(h=>marked(h,c)) : [];
  }

  function prepare(c,m,context) {
    const b=global.Opening.bounds(m,c);
    const marks=marksIn(m,c);
    const exactCount=b.exhaustive && b.count===b.maxCount;
    const scope={...c};
    if (exactCount) {
      scope.count ??= b.count;
      scope.tiles ??= b.tiles;
    }
    // A low-count solution cannot be real if its total is below the minimum
    // price of the collection outlines that must be in this clue.
    let lower=b.count+marks.length, upper=b.exhaustive ? b.maxCount : 120;
    if (c.mean?.mode==='full') {
      const average=coins(c.mean);
      lower=Math.max(lower,Math.ceil(b.minimum/(average+.01)));
      if (b.exhaustive) upper=Math.min(upper,Math.floor(b.maximum/(average-.01)));
    }
    const areaLimit=120-(m?.tiles || 0)+b.maxTiles;
    let r=assess(scope,context,lower,upper,areaLimit);
    if (!marks.length && b.count>0 && b.count===b.maxCount && r.amount!=null && !r.estimated &&
        ((scope.count ?? r.n)===b.count || scope.tiles===b.tiles)) {
      const expected=global.Opening.condition(m,c,r.amount);
      if (expected===false) {
        // If the least-count option would consist exclusively of these lots,
        // and their shapes rule it out, try the next count before giving up.
        if (scope.count==null && scope.tiles==null && r.rows?.length>1) {
          r=assess(scope,context,b.count+1,upper,areaLimit);
        } else {
          r={error:true,note:'已见轮廓拼不出这个金额，请核对'};
        }
      } else if (expected) {
        r.expected=expected;
        r.uncertain=false;
      }
    }
    const pool=context.catalog.filter(i=>global.Opening.matches(i,c));
    const ids=new Set(pool.map(i=>i.id));
    const hasInferred=m?.lots.some(g=>g.geometry && g.goods.every(i=>ids.has(i.id)));
    return {c,b,marks,pool,ids,exactCount,hasInferred,...r};
  }

  // Mandatory overlap comes from the observed board and fully contained
  // scopes. For crossing text clues, take the smaller of the two estimates
  // of the intersection. Never deduct more than the new clue can contain.
  function shared(r,hit,closed,complete,config,shown) {
    const fixed=hit.filter(e=>e.opening || e.source.pool.every(i=>r.ids.has(i.id)));
    // A price already accounted for still contributes to the intersection,
    // even if the same category's outlines have since been revealed.
    const crossPool=r.pool.filter(i=>(!complete || i.type!==1) &&
      (closed.has(i.id) || !shown?.has(i.type)));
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


  // An outline and a category label are different facts. Both can rule out
  // an anonymous rectangle, but only a complete outline set closes the type
  // for additional value. Never use a filtered lot to prove its own exclusion.
  function categoryEvidence(m,context) {
    const shown=new Set(), identified=new Set();
    if (!m?.universal || (m.covered && !m.fullSeen)) return {shown,identified};
    const present=t=>m.lots.some(g=>g.goods.every(i=>i.type===t));
    const dashed=t=>m.hints?.some(h=>h.kind===t);
    for (const id of context.revealed || []) {
      const t=Number(id);
      if (present(t) && !dashed(t) && !m.excluded?.some(h=>h.kind===t)) shown.add(t);
    }
    for (const id of context.identified || []) {
      const t=Number(id);
      if (present(t) || dashed(t)) identified.add(t);
    }
    return {shown,identified};
  }

  function exclusionReasons(types,{shown,identified}) {
    const reasons=[];
    for (const [ids,label] of [[shown,'轮廓已齐'],[identified,'品类已标']]) {
      const names=types.filter(t=>ids.has(t) && (ids===shown || !shown.has(t))).map(t=>categories[t].slice(0,2));
      if (names.length) reasons.push('排除'+names.join('、')+'（'+label+'）');
    }
    return reasons;
  }

  // Additional journal observations are constraints, never additive prices.
  function journalRules(m,events,catalog) {
    const banned=new Set(), notes=[];
    let largest=null;
    const known=[...(m?.raw || []),...(m?.hints || [])];
    for (const e of events || []) {
      if (e.kind==='highestOutline') {
        const active=e.grade!=null && known.some(i=>i.rarity===e.grade && i.w) &&
          !known.some(i=>i.rarity!=null && i.rarity<e.grade);
        if (active) for (let g=0;g<e.grade;g++) banned.add(g);
        notes.push({e,title:'最高品质轮廓',text:active ?
          '此前完整棋盘的实线品质均已知，暂按 '+grades[e.grade]+' 为最高品质。' : '暂不能确认最高品质。'});
      } else if (e.kind==='gradeOutlines') {
        const g=Number(e.value);
        const active=m?.fullSeen && known.some(i=>i.rarity===g && i.w) &&
          !m.hints?.some(i=>i.rarity===g);
        if (active) banned.add(g);
        notes.push({e,title:grades[g]+'轮廓已揭示',text:active ?
          '其他未知品质的物品已排除此品质。' : '等待完整棋盘确认。'});
      } else if (e.kind==='largestPrice') {
        const note={e,title:'占格最多的一件',text:priceText(e.value)+'，暂不能定位。'};
        notes.push(note);
        if (!m?.fullSeen || !m.count || m.ignored || m.excluded?.length) continue;
        const max=Math.max(...m.lots.map(g=>g.w*g.h));
        const eligible=m.lots.filter(g=>g.w*g.h===max && g.goods.some(i=>i.price===e.value));
        if (eligible.length!==1 || eligible[0].places.length!==1) continue;
        // A tie or space to hide another matching item prevents assignment.
        const canHide=i=>{
          for (let y=0;y<=10-i.height;y++) for (let x=0;x<=12-i.width;x++)
            if (m.raw.every(a=>a.col>=x+i.width || x>=a.col+a.w ||
                a.row>=y+i.height || y>=a.row+a.h)) return true;
          return false;
        };
        if (catalog.some(i=>i.price===e.value && cells(i)>=max && canHide(i))) continue;
        largest={g:eligible[0],price:e.value};
        const p=largest.g.places[0];
        note.text='第 '+(p.row+1)+' 行第 '+(p.col+1)+' 列 · '+max+' 格，按 '+priceText(e.value)+' 计入棋盘。';
      }
    }
    const allow=i=>!banned.has(i.rarity);
    if (!m?.count || (!banned.size && !largest)) return {m,notes,allow};
    const lots=m.lots.map(g=>{
      const choices=g.goods.filter(i=>(g!==largest?.g || i.price===largest.price) &&
        (g.rarity!=null || allow(i)));
      if (!choices.length || choices.length===g.goods.length) return g;
      const reason=g===largest?.g ? '占格最多的一件价值 '+priceText(largest.price) :
        '按轮廓线索排除 '+[...new Set(g.goods.filter(i=>!allow(i)).map(i=>grades[i.rarity]))].join('、');
      return reweight(g,choices,reason);
    });
    return {m:withLots(m,lots),notes,allow};
  }

  function reweight(g,choices,reason) {
    const total=sum(choices,i=>i.p);
    const goods=choices.map(i=>({...i,p:i.p/total})).sort((a,b)=>b.p-a.p);
    const mean=goods.length===1 ? goods[0].price : sum(goods,i=>i.p*i.price);
    return {...g,goods,mean,originalCount:g.originalCount ?? g.goods.length,
      reasons:[...(g.reasons || []),reason]};
  }
  const withLots=(m,lots)=>({...m,lots,visible:sum(lots,g=>g.mean*g.places.length)});

  // Only the derived board promotes marks to priced rectangles. A subsequent
  // scan, edit or clue removal always starts again from the raw observations.
  function inferOutlines(m,evidence,clues,{catalog,config},allow) {
    if (!m?.hints?.length || !m.raw || m.skipInference) return m;
    const excluded=new Set([...evidence.shown,...evidence.identified]);
    const bounds=clues.filter(c=>c.count!=null || c.tiles!=null || c.total!=null)
      .map(c=>({c,b:global.Opening.bounds(m,c),n:marksIn(m,c).length}));
    const sources=m.hints.map(h=>{
      const all=catalog.filter(i=>(h.kind==null || i.type===h.kind) &&
        (h.rarity==null || i.rarity===h.rarity));
      let pool=all.filter(i=>(h.kind!=null || !excluded.has(i.type)) && (h.rarity!=null || allow(i)));
      const constraints=[];
      for (const {c,b,n} of bounds) {
        // Reserve at least one cell per other mark that certainly belongs
        // to this scope. Never assume that all unused cells belong to h.
        const others=n-Number(marked(h,c));
        const accepts=i=>!global.Opening.matches(i,c) ||
          ((c.count==null || b.count+others+1<=c.count) &&
           (c.tiles==null || b.tiles+others+cells(i)<=c.tiles) &&
           (c.total==null || b.minimum+i.price<=c.total));
        const next=pool.filter(accepts);
        if (next.length<pool.length) constraints.push({c,accepts});
        pool=next;
      }
      return {all,pool,constraints};
    });
    const placements=global.Opening.fitHints(m,sources.map(s=>s.pool));
    if (!placements) return m;
    const board={...m,lots:m.lots.slice(),raw:m.raw.slice(),hints:[],inferredCount:0};
    for (const [k,h] of m.hints.entries()) {
      const {options,limits}=placements[k];
      const {all,pool,constraints}=sources[k];
      const loc=options.length===1 ? options[0] : null;
      const same=i=>i.width===loc.w && i.height===loc.h;
      const choices=loc && pool.filter(same);
      const model=loc && global.CatalogTabs.modelDistribution(choices,config);
      if (!model) {
        board.hints.push({...h,sizes:options.map(r=>r.w+'×'+r.h)});
        continue;
      }
      const original=all.filter(same);
      const removed=[...new Set(original.filter(i=>h.kind==null && excluded.has(i.type)).map(i=>i.type))];
      const goods=choices.map(i=>({...i,p:model.probabilities.get(i.id)})).sort((a,b)=>b.p-a.p);
      const size=loc.w+'×'+loc.h;
      const reasons=exclusionReasons(removed,evidence);
      for (const {c,accepts} of constraints) {
        if (original.some(i=>!accepts(i) && !removed.includes(i.type))) reasons.push(name(c)+'线索限制');
        else if (!limits.length) limits.push('结合'+name(c)+'线索');
      }
      const geometry=['以虚线格为左上角',...new Set(limits),'可放的目录轮廓只剩 '+size].join('，')+'。';
      board.lots.push({...loc,goods,mean:model.mean,places:[{row:h.row,col:h.col}],geometry,
        originalCount:original.length,reasons});
      board.raw.push({...loc,inferredOutline:true});
      board.inferredCount++;
      board.visible+=model.mean;
      board.count++;
      board.tiles+=loc.w*loc.h;
    }
    return board;
  }

  function filterOutlines(m,{shown,identified},config) {
    if (!m?.count || (!shown.size && !identified.size)) return {m};
    const excluded=new Set([...shown,...identified]);
    const lots=[];
    for (const g of m.lots) {
      const types=new Set(g.goods.map(i=>i.type));
      // A named, manually pinned or catalogue-unique type is already known.
      if (g.kind!=null || types.size===1) {lots.push(g);continue;}
      const removed=[...types].filter(t=>excluded.has(t));
      if (!removed.length) {lots.push(g);continue;}
      const choices=g.goods.filter(i=>!excluded.has(i.type));
      const model=global.CatalogTabs.modelDistribution(choices,config);
      if (!model) {
        const p=g.places[0];
        return {m,warning:'第 '+(p.row+1)+' 行 '+(p.col+1)+' 列的候选品类都被排除了，请核对轮廓或取消品类标记。'};
      }
      const goods=choices.map(i=>({...i,p:model.probabilities.get(i.id)}));
      const reasons=exclusionReasons(removed,{shown,identified});
      lots.push({...g,goods,mean:model.mean,reasons,originalCount:g.goods.length});
    }
    return {m:{...m,lots,visible:sum(lots,g=>g.mean*g.places.length)}};
  }

  // A hard upper bound (including zero) can exclude colours/categories from
  // an open outline. Narrow only on logical impossibility, never on the mean.
  function restrictBoard(m,clues) {
    const savings=new Map();
    if ((!m?.count && !m?.hints?.length) || !clues.length) return {m,savings};
    let changed=false;
    const active=clues.filter(c=>c.count!=null || c.tiles!=null || c.total!=null);
    for (let pass=0;pass<=active.length;pass++) {
      changed=false;
      for (const c of active) {
        const b=global.Opening.bounds(m,c);
        const located=b.count+marksIn(m,c).length;
        if (c.count!=null && located>c.count)
          return {m,savings,warning:name(c)+' 已见 '+located+' 件（含虚线），超过线索的 '+c.count+' 件，请核对。'};
        if (c.tiles<b.tiles || c.total<b.minimum) continue;
        const lots=[];
        let adjustment=0;
        for (const g of m.lots) {
          const must=g.goods.every(i=>global.Opening.matches(i,c));
          const floor=must ? Math.min(...g.goods.map(i=>i.price)) : 0;
          const choices=g.goods.filter(i=>!global.Opening.matches(i,c) ||
            ((must || c.count==null || located<c.count) &&
             (must || c.tiles==null || b.tiles+cells(i)<=c.tiles) &&
             (c.total==null || b.minimum-floor+i.price<=c.total)));
          if (!choices.length) return {m,savings,warning:'线索与已见物品不相容，请核对「'+name(c)+'」。'};
          if (choices.length===g.goods.length) {lots.push(g);continue;}
          const p=sum(choices,i=>i.p);
          const goods=choices.map(i=>({...i,p:i.p/p}));
          const mean=goods.length===1 ? goods[0].price : sum(goods,i=>i.p*i.price);
          const reasons=[...new Set([...(g.reasons || []),name(c)+'线索限制'])];
          lots.push({...g,goods,mean,reasons,originalCount:g.originalCount ?? g.goods.length});
          adjustment+=(mean-g.mean)*g.places.length;
          changed=true;
        }
        m={...m,lots,visible:m.visible+adjustment};
        if (Math.abs(adjustment)>epsilon) savings.set(c,(savings.get(c)||0)+adjustment);
        const warning=global.Opening.conflict(m,active);
        if (warning) return {m,savings,warning};
      }
      if (!changed) break;
    }
    return {m,savings};
  }

  // Only compare hard facts for contained scopes. Counts and values inferred
  // from statistical priors are not evidence of a contradiction.
  function nestedConflict(rows) {
    for (const parent of rows) {
      if (!parent.pool.length) continue;
      const sub=rows.filter(r=>r!==parent && r.pool.length &&
        r.pool.every(i=>parent.ids.has(i.id)));
      for (const field of ['count','tiles','total']) {
        const bound=parent.c[field];
        if (bound==null) continue;
        if (sub.some(r=>r.c[field]>bound)) return name(parent.c)+' 小于已知子组，请核对线索。';
        for (const part of new Set(sub.map(r=>partition(r.c)))) {
          const same=sub.filter(r=>partition(r.c)===part && r.c[field]!=null);
          if (same.length>1 && same.every((r,j)=>same.slice(0,j).every(t=>!t.pool.some(i=>r.ids.has(i.id)))) &&
              sum(same,r=>r.c[field])>bound) return name(parent.c)+' 小于各子组合计，请核对线索。';
        }
      }
    }
    return '';
  }

  // Value the union, not the sum of partition subtotals. Each entry carries
  // expected units AND money. A count consumes units; a price consumes money.
  // A complete collection snapshot closes that category to new estimates.
  function combine(m,clues,context) {
    const {catalog,config}=context;
    const universal=!!(context.universal || m?.universal);
    const inputs=[...clues].filter(c=>universal || c.category!=='4');
    const evidence=categoryEvidence(m,context);
    const {shown,identified}=evidence;
    const filtered=filterOutlines(m,evidence,config);
    const rules=journalRules(filtered.m,universal ? context.events : [],catalog);
    m=rules.m;
    let before=global.Opening.conflict(m,inputs) || filtered.warning;
    if (universal && !before) {
      m=inferOutlines(m,evidence,inputs,context,rules.allow);
      if (m?.inferredCount) before=global.Opening.conflict(m,inputs);
    }
    const base=m?.visible || 0;
    const narrowed=universal && !before ? restrictBoard(m,inputs) : {m,savings:new Map()};
    m=narrowed.m;
    const rows=inputs.map(c=>prepare(c,m,context));
    const result={base,rows,net:0,amount:base,hasValue:!!m?.count,shown,identified,notes:rules.notes};
    if (m?.inferredCount) result.board=m; // leave the pause control available on conflict
    result.warning=before || narrowed.warning || (universal && nestedConflict(rows));
    if (result.warning) {
      // Keep correction controls available if the marks conflict.
      if (shown.size || identified.size) result.focus=categorySummary(m,[],catalog,config);
      return result;
    }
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
        result.warning='棋盘与线索至少占 '+required+' 格，超过 120 格，请核对。';
        return result;
      }
    }

    const priced=rows.filter(r=>r.amount!=null && !r.error);
    m=allocateGrade(m,priced,context,rules,shown);
    result.net=reconcile(m,priced,catalog,config,universal,shown);
    result.hasValue ||= priced.length>0;
    if (universal) result.focus=categorySummary(m,priced,catalog,config);
    // Price the board with the remaining valid candidates. A correction to
    // an existing outline belongs to the displayed board, not the count delta.
    result.board=m;
    result.base=m?.visible || 0;
    for (const r of rows) {
      const adjustment=narrowed.savings.get(r.c);
      if (!adjustment) continue;
      const reason=r.c.count!=null && r.c.count===r.b.count+r.marks.length ?
        '其余轮廓已排除「'+name(r.c)+'」' : '已筛选轮廓候选';
      r.explanation=[r.explanation || r.note,reason+'，已见估价 '+(adjustment<0?'−':'＋')+
        priceText(Math.abs(adjustment))].filter(Boolean).join(' · ');
    }
    result.amount=result.base+result.net;
    if (universal) result.examples=shapeExamples(result,rules.allow,config);
    result.unpriced=rows.length-priced.length;
    result.mixed=!universal && priced.some(r=>!r.c.category && r.pool.some(i=>i.type===4) && !r.estimated);
    return result;
  }

  // A crossing price (e.g. all equipment) pays for matching dashed marks
  // even though their outlines are not in the board's monetary ledger.
  // Allocate other known intersections at their own conditional mean, only
  // from the units the count clue is paying for. Never price a mark alone.
  function countMarks(r,included,fresh,config) {
    const paid=new Map(), pending=[];
    for (const h of r.marks) {
      const prior=included.find(t=>marked(h,t.c));
      if (prior) {
        paid.set(prior,(paid.get(prior)||0)+1);
      } else if (h.kind!=null && h.rarity!=null) {
        const pool=fresh.filter(i=>i.type===h.kind && i.rarity===h.rarity);
        const model=global.CatalogTabs.modelDistribution(pool,config);
        if (model) pending.push({pool,model});
      }
    }
    const covered=sum([...paid.values()],n=>n);
    const facts=[];
    if (covered) {
      const n=r.b.count+covered;
      facts.push((r.hasInferred?'已计':'实线')+' '+r.b.count+' 件 ＋ 虚线 '+covered+' 件 ＝ '+n+' 件'+(n===r.c.count?'，已齐':''));
      for (const [t,k] of paid) {
        const source=name(t.c)+(t.c.total!=null?'总价':t.c.mean?.mode==='full'?'均价估值':'估值');
        facts.push('虚线 '+k+' 件已含在'+source+'中');
      }
    }
    return {covered,pending,facts};
  }

  const areaPrice=r=>r.c.shape && !r.c.quality && !r.c.category && !r.estimated &&
    !r.error && !r.uncertain && r.amount!=null;

  // When both a priced shape and unpriced grey outlines can consume the
  // same remaining grade tiles, allocate those tiles jointly. Conditional
  // estimate only: prefer fitting the known lots, never invent a new one.
  function allocateGrade(m,rows,context,rules,shown) {
    if (!m?.universal || !m.fullSeen || m.hints?.length || m.ignored || m.excluded?.length) return m;
    const grades=rows.filter(r=>r.estimated && r.c.quality && r.c.tiles!=null &&
      !r.c.category && !r.c.shape && r.c.count==null && r.c.tiles>r.b.tiles);
    if (grades.length!==1) return m;
    const grade=grades[0], q=+grade.c.quality, left=grade.c.tiles-grade.b.tiles;
    const shapes=rows.filter(r=>areaPrice(r) && r.n && r.pool.some(i=>i.rarity===q));
    if (!shapes.length || left>12 || shapes.some((r,k)=>shapes.slice(k+1).some(t=>
      r.pool.some(i=>t.ids.has(i.id))))) return m;
    const inside=(g,r)=>r.ids.has(g.goods[0].id);
    const mixed=g=>g.goods.some(i=>i.rarity===q) && g.goods.some(i=>i.rarity!==q);
    const rest=m.lots.filter(g=>mixed(g) && !shapes.some(r=>inside(g,r)));
    // Exact price conditioning uses the original choice objects as keys.
    // Never replace those choices with a weaker joint estimate.
    if (!rest.length || rows.some(r=>r.expected && rest.some(g=>g.goods.some(i=>r.expected.has(i))))) return m;
    const unit=[1,...Array(left).fill(0)];
    const merge=(a,b)=>a.map((_,t)=>a.slice(0,t+1).reduce((v,p,k)=>v+p*b[t-k],0));
    let priced=unit;
    const sources=[];
    for (const r of shapes) {
      const seen=m.lots.filter(g=>inside(g,r));
      const missing=r.n-r.b.count;
      if (missing<0 || missing>3) return m;
      if (!missing && !seen.some(mixed)) continue;
      const slots=[];
      for (const g of seen) {
        const choices=g.goods.map(i=>({p:i.p,price:i.price,tiles:mixed(g) && i.rarity===q ? cells(i) : 0}));
        for (const _ of g.places) slots.push(choices);
      }
      if (missing) {
        const fresh=r.pool.filter(i=>!shown.has(i.type) && rules.allow(i));
        const model=global.CatalogTabs.modelDistribution(fresh,context.config);
        if (!model) return m;
        const choices=fresh.map(i=>({p:model.probabilities.get(i.id),price:i.price,tiles:i.rarity===q ? cells(i) : 0}));
        for (let k=0;k<missing;k++) slots.push(choices);
      }
      const odds=global.MeanCombinations.priceByTiles(slots,r.amount,left);
      if (!odds) return m;
      priced=merge(priced,odds);
      sources.push(name(r.c));
    }
    if (!sources.length) return m;
    const slots=rest.flatMap(g=>g.places.map(()=>g));
    const distributions=slots.map(g=>{
      const p=sum(g.goods,i=>i.rarity===q ? i.p : 0), area=g.w*g.h;
      return unit.map((_,t)=>t===0 ? 1-p : t===area ? p : 0);
    });
    const prefix=[priced], suffix=[unit];
    for (const d of distributions) prefix.push(merge(prefix[prefix.length-1],d));
    if (!prefix[slots.length][left]) return m;
    for (const d of distributions.reverse()) suffix.push(merge(suffix[suffix.length-1],d));
    const title=name(grade.c)+'还剩 '+left+' 格，结合 '+sources.join('、')+' 物品的总价估算概率';
    let adjusted=false;
    const lots=m.lots.map(g=>{
      const k=slots.indexOf(g);
      if (k<0) return g;
      const others=merge(prefix[k],suffix[slots.length-1-k]);
      // Unseen lots could still exist. This heuristic may shift probability,
      // never declare a grey item certain on its own.
      if (!others[left] || !others[left-g.w*g.h]) return g;
      adjusted=true;
      const goods=g.goods.map(i=>({...i,p:i.p*others[left-(i.rarity===q ? cells(i) : 0)]}));
      return reweight(g,goods,title);
    });
    if (!adjusted) return m;
    grade.allocation='已确认 '+grade.b.tiles+' 格。余下 '+left+' 格已结合 '+sources.join('、')+
      ' 物品的总价分配给候选物品，暂不另补价';
    return withLots(m,lots);
  }

  function shapeExamples(result,allow,config) {
    if (!result.board?.count || result.warning) return [];
    const {board,rows,shown}=result;
    return rows.filter(r=>areaPrice(r) && r.c.mean?.mode==='full' && r.b.count).map(r=>{
      const slots=board.lots.filter(g=>r.ids.has(g.goods[0].id)).flatMap(g=>{
        const choices=g.goods.filter(i=>rows.every(t=>!t.fit || !t.ids.has(i.id) || t.fit.has(i)));
        return g.places.map(()=>choices);
      });
      const hidden=r.pool.filter(i=>!shown.has(i.type) && allow(i) && rows.every(t=>{
        if (!t.ids.has(i.id) || t===r) return true;
        const count=t.c.count ?? (!t.estimated ? t.n : undefined);
        if (count!=null && count<=t.b.count) return false;
        if (t.c.tiles!=null) {
          if (t.b.tiles+cells(i)>t.c.tiles) return false;
          if (count===t.b.count+1 && t.b.tiles+cells(i)!==t.c.tiles) return false;
        }
        return t.c.total==null || t.b.minimum+i.price<=t.c.total;
      })).map(i=>({...i,p:config.weights[i.id]}));
      // A missing piece pinned down by another group occupies one of
      // the unseen slots, not an extra slot. Avoid adding two constraints
      // as two pieces when their scopes might intersect.
      const extra=rows.filter(t=>t.remaining?.length && t.remaining.every(i=>r.ids.has(i.id)));
      const required=extra.length===1 ? [extra[0].remaining] : [];
      const fixed=[...slots,...required];
      const rest=extra.length===1 ? hidden.filter(i=>!extra[0].ids.has(i.id)) : hidden;
      return {shape:r.c.shape,average:coins(r.c.mean),seen:slots.length,
        rows:r.rows,example(n,total){
          if (n<fixed.length || n-slots.length>3) return null;
          return global.MeanCombinations.boardExample([...fixed,...Array(n-fixed.length).fill(rest)],total);
        }};
    });
  }

  // A grade/category can be covered by the UNION of several paid shapes.
  // Use the selected count, not a statistical count. A residual shape is
  // compulsory only if the other pieces can fit the remaining tile budget.
  function paidShapes(m,r,included,config,shown,ledger) {
    if (!m?.universal || r.c.shape || !(r.c.quality || r.c.category) || r.estimated || r.uncertain) return;
    const n=r.c.count ?? r.n, missing=n-r.b.count, room=r.c.tiles-r.b.tiles;
    if (n==null || missing<0 || missing && !(room>0) || !missing && room>0) return;
    const paid=included.filter(areaPrice);
    if (!paid.length) return;
    const cover=new Set(), outside=new Set();
    let remaining=[];
    const covered=i=>{
      const row=paid.find(t=>t.ids.has(i.id));
      if (!row) return false;
      cover.add(row);
      return true;
    };
    let fit;
    if (missing) {
      const sizes=new Set(r.pool.map(cells));
      let possible=1n;
      for (let k=1;k<missing;k++) {
        let next=0n;
        for (const size of sizes) next|=possible<<BigInt(size);
        possible=next;
      }
      const options=r.pool.filter(i=>room>=cells(i) && (possible & (1n<<BigInt(room-cells(i)))));
      if (!options.length || !options.every(covered)) return;
      const capacity=sum([...cover],t=>(t.n ?? t.c.count)==null ? missing :
        Math.max(0,(t.n ?? t.c.count)-t.b.count));
      if (capacity+r.b.maxCount-r.b.count<missing) return;
      // When one item remains, its area is known even without a location.
      // Condition the visible prices on this extra slot. It never becomes
      // a new board item, and its value belongs to its paid shape alone.
      if (missing===1 && r.b.count===r.b.maxCount && m.fullSeen && !m.ignored && !m.excluded?.length) {
        const h=r.marks[0];
        const pool=options.filter(i=>!shown?.has(i.type) && (h?.kind==null || h.kind===i.type) &&
          (h?.rarity==null || h.rarity===i.rarity) &&
          (!h?.sizes?.length || h.sizes.includes(i.width+'×'+i.height)));
        const model=global.CatalogTabs.modelDistribution(pool,config);
        if (model) {
          const goods=pool.map(i=>({...i,p:model.probabilities.get(i.id)}));
          const lots=[...m.lots,{goods,places:[{}]}];
          fit=global.Opening.condition({lots},r.c,r.amount);
          if (fit===false) return;
          if (fit) remaining=goods.filter(i=>fit.has(i));
        }
      }
    }
    for (const g of m.lots) {
      if (!g.goods.every(i=>r.ids.has(i.id)) || covered(g.goods[0])) continue;
      for (const i of g.goods) outside.add(i);
    }
    if (!cover.size || (outside.size && !fit)) return;
    const title=[...cover].map(t=>name(t.c)).sort().join('、');
    const rest=missing ? '，余 '+missing+' 件共 '+room+' 格' : '';
    const last=remaining.length===1 ? remaining[0] : null;
    const item=last && (last.name || last.candidates?.find(c=>c.gameId===last.confirmed)?.name ||
      (last.candidates?.length===1 ? last.candidates[0].name : ''));
    const inferred=last ? '，推算为'+(item ? '「'+item+'」' : '')+priceText(last.price) : '';
    const start='已见 '+r.b.count+' 件'+rest+inferred;
    let delta=0;
    if (outside.size) {
      if (included.some(t=>[...outside].some(i=>t.ids.has(i.id)))) return;
      for (const e of ledger) if (e.opening && outside.has(e.i)) {
        e.n=fit.get(e.i) || 0;
        delta+=e.n*e.i.price-e.value;
        e.value=e.n*e.i.price;
      }
    } else if (sum([...cover],t=>t.amount)<r.amount) return;
    const detail=outside.size ? '这件已含在 '+room+' 格线索中，只校正其余已见物品' :
      '均已含在 '+title+' 的货值中，不再补价';
    return {delta,fit,remaining,explanation:start+'。'+detail};
  }

  // Use the same overlap rules for the overall amount and its breakdown.
  // The latter runs on copies of prepared rows and never modifies the total.
  function reconcile(m,priced,catalog,config,universal,shown) {
    let net=0;
    const ledger=[], closed=new Set();
    if (m?.complete) for (const i of catalog) if (i.type===1) closed.add(i.id);
    for (const g of m?.lots || []) for (const i of g.goods) {
      const n=g.places.length*i.p;
      ledger.push({i,n,value:n*i.price,opening:true});
    }
    // Exact totals take precedence over subsets. Use a fixed order for
    // crossing scopes, independent of which screen was scanned first.
    const rank=r=>{
      if (r.estimated) return 5;
      if (!universal) return r.c.category==='1' ? 0 : 1;
      if (!r.c.shape && !r.c.quality && !r.c.category) return r.open ? 3 : 0;
      // Disjoint shape prices can replace the board's entire prior, even
      // downward. Do this before a crossing subtotal creates synthetic units.
      // Manually selecting the default count must not reorder the ledger.
      return areaPrice(r) ? 1 : 2;
    };
    priced.sort((a,b)=>rank(a)-rank(b) ||
      (universal && a.estimated ? a.ids.size-b.ids.size : b.ids.size-a.ids.size) || key(a.c).localeCompare(key(b.c)));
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
      const contained=r.allocation ? {delta:0,explanation:r.allocation} :
        paidShapes(m,r,included,config,shown,ledger);
      if (contained) {
        Object.assign(r,contained);
        net+=r.delta;
        continue;
      }
      const hit=ledger.filter(e=>ids.has(e.i.id));
      // Whole-category reveals constrain NEW units only. Explicit prices
      // can still correct the board, and the lots retain their actual value.
      const excluded=r.estimated && !c.category ? shown : null;
      const {value:overlap,count:seen,tiles:occupied}=shared(r,hit,closed,m?.complete,config,excluded);
      const unpaid=pool.filter(i=>!closed.has(i.id));
      const fresh=excluded?.size ? unpaid.filter(i=>!excluded.has(i.type)) : unpaid;
      const narrowed=fresh.length<unpaid.length;
      const labels=items=>[...new Set(items.map(i=>i.type))].sort().map(t=>categories[t].slice(0,2)).join('、');
      const measure=!r.estimated && (c.total!=null || c.mean?.mode==='full');
      const count=c.count ?? r.n;
      const sameLots=!r.marks.length && b.count>0 && b.count===b.maxCount &&
        (count===b.count || c.tiles===b.tiles) && hit.every(e=>e.opening);
      const from=hit.every(e=>e.opening) ? (universal?'已见物品':'收藏') : '已计部分';
      const model=global.CatalogTabs.modelDistribution(fresh,config);
      let units=0, delta=0, markedValue=0;
      const replace=measure && (whole || (universal ? hit.every(e=>e.opening) && overlap>r.amount :
        c.category==='1' && (b.exhaustive || overlap>r.amount)) || sameLots);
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
        r.explanation=(whole ? '全箱金额覆盖已计部分' : (universal?'已见货值按线索修正':'按线索更新收藏'))+
          (overlap ? ' · 原计 '+priceText(overlap) : '');
      } else if (narrowed && !fresh.length) {
        r.categoriesCovered=true;
        const paid=labels(pool.filter(i=>closed.has(i.id)));
        r.explanation=labels(unpaid)+'已按轮廓计价'+(paid?' · '+paid+'已有线索估值':'')+' · 不再补价';
      } else if (!model) {
        r.explanation=hit.length ? '已含在'+from+'中，不重复计入' : '没有新增物品';
      } else if (r.estimated) {
        const byTiles=c.count==null && c.tiles!=null;
        const marks=universal && !byTiles && r.marks.length ? countMarks(r,included,fresh,config) : null;
        const amount=byTiles ? c.tiles : c.count;
        const pending=marks?.pending || [];
        // The sampled overlap may already include these units. Use the
        // observed intersection as a floor, never add it to that sample.
        const boardCount=sum(hit,e=>e.opening ? e.n : 0);
        const deduct=byTiles ? occupied : Math.min(amount-pending.length,
          Math.max(seen,boardCount+(marks?.covered || 0)));
        const unit=byTiles ? ' 格' : ' 件';
        const avgArea=sum(fresh,i=>cells(i)*model.probabilities.get(i.id));
        units=byTiles ? (deduct>epsilon || narrowed ? Math.max(0,amount-deduct)/avgArea : r.n)
                      : Math.max(0,amount-deduct-pending.length);
        // Jewellery can occupy a share of a mixed count. Leave its price at
        // zero rather than treating every such item as a non-jewellery item.
        const avg=universal ? model.mean : sum(fresh,i=>i.type===4 ? 0 : i.price*model.probabilities.get(i.id));
        delta=units*avg;
        const facts=marks?.facts || [];
        const located=b.count+(marks?.covered || 0);
        r.countCovered=!byTiles && amount===located;
        if (r.countCovered && !facts.length) facts.push('已见 '+amount+' 件，件数已齐');
        if (deduct>epsilon && (!facts.length || deduct>located+epsilon))
          facts.push('扣'+from+'约 '+format(Math.min(amount,deduct))+unit);
        if (pending.length) {
          markedValue=sum(pending,p=>p.model.mean);
          facts.push('未计价虚线 '+pending.length+' 件按品类和品质估 '+priceText(markedValue));
          for (const part of pending) for (const i of part.pool) {
            const n=part.model.probabilities.get(i.id);
            ledger.push({i,n,value:n*i.price,opening:false,source:r});
          }
        }
        if (narrowed && delta>=epsilon) facts.push('仅补估'+labels(fresh));
        if (delta>=epsilon && byTiles && universal && r.marks.length) {
          // An area clue pays by cell. Its effective mean item count can
          // be smaller than the number of dashed items actually on screen.
          facts.push('已见虚线 '+r.marks.length+' 件');
          const remaining=amount-deduct;
          facts.push('约 '+format(remaining)+' 格 × '+priceText(delta/remaining)+'/格');
        } else if (delta>=epsilon) facts.push('约 '+format(units)+' 件 × '+priceText(avg));
        else if (!pending.length && !r.countCovered) facts.push('无新增');
        r.explanation=facts.join(' · ');
      } else {
        delta=Math.max(0,r.amount-overlap);
        units=count==null ? delta/model.mean : Math.max(0,count-seen);
        r.explanation=overlap>epsilon ? '原值 '+priceText(r.amount)+' − '+from+'约 '+
          priceText(Math.min(r.amount,overlap)) : r.note;
      }
      if (measure && r.marks.length) r.explanation+=' · 含虚线 '+r.marks.length+' 件';
      if (Math.abs(delta)<epsilon) delta=0;
      if (model && delta>0 && !replace) {
        const pricedPool=r.estimated && !universal ? fresh.filter(i=>i.type!==4) : fresh;
        const share=global.CatalogTabs.modelDistribution(pricedPool,config);
        for (const i of fresh) {
          const n=units*model.probabilities.get(i.id);
          const value=share ? delta*(share.probabilities.get(i.id)||0)*i.price/share.mean : 0;
          ledger.push({i,n,value,opening:false,source:r});
        }
      }
      for (const id of ids) closed.add(id);
      included.push(r);
      r.delta=delta+markedValue;
      net+=r.delta;
    }
    return net;
  }

  // Count only evidence attributable to a single category. Reconcile that
  // subset independently: a broad total may have absorbed a category's delta
  // in the main ledger, while the category amount itself is still known.
  const focusTypes=[1,0,3,2,4,5];
  // Count the same evidence as the amount. A category-wide count already
  // includes its visible lots. Do not infer a count from a total price alone.
  function categoryCount(group, evidence, lots, seen) {
    if (group?.c.count!=null) return {count:group.c.count};
    if (group?.amount===0) return {count:0};
    if (group?.n!=null) {
      return {count:group.n,approxCount:!!(group.estimated || group.open || group.uncertain)};
    }
    if (!evidence.length) return {count:seen || null};

    // Subgroups can overlap one another and ambiguous board lots. Report only
    // the guaranteed minimum, counting clear non-members outside each scope.
    let lower=seen;
    for (const r of evidence) {
      const n=r.c.count ?? (r.estimated || r.uncertain ? null : r.n);
      if (n==null || !n) continue;
      const outside=sum(lots,g=>g.goods.some(i=>r.ids.has(i.id)) ? 0 : g.places.length);
      lower=Math.max(lower,outside+n);
    }
    return {count:lower || null,minCount:lower>0};
  }

  function categorySummary(m,priced,catalog,config) {
    const parts=focusTypes.map(type=>{
      const lots=(m?.lots || []).filter(g=>g.goods.every(i=>i.type===type));
      const evidence=priced.filter(r=>r.c.category===String(type) ||
        (r.pool.length>0 && r.pool.every(i=>i.type===type))).map(r=>({...r}));
      const visible=sum(lots,g=>g.mean*g.places.length);
      const seen=sum(lots,g=>g.places.length);
      const tiles=sum(lots,g=>g.w*g.h*g.places.length);
      const inferred=sum(lots,g=>g.kind==null || g.geometry ? g.places.length : 0);
      const entry={type,label:categories[type],seen,tiles,inferred,visible,count:null,amount:null,estimated:false,clues:evidence.length};
      if (!seen && !evidence.length) return entry;
      const group=evidence.find(r=>!r.c.shape && !r.c.quality && r.c.category===String(type));
      // Marks contribute to the minimum only when the category amount
      // actually includes them. They occupy no assumed number of tiles.
      entry.marked=group?.marks.length || 0;
      Object.assign(entry,categoryCount(group,evidence,lots,seen+entry.marked));
      const measured=group && !group.estimated;
      const adjustment=evidence.length ? reconcile({lots},evidence,catalog,config,true) : 0;
      entry.amount=measured ? group.amount : Math.max(0,visible+adjustment);
      entry.estimated=measured ? !!(group.c.total==null && (group.open || group.uncertain)) :
        lots.some(g=>g.goods.some(i=>i.price!==g.goods[0].price)) ||
        evidence.some(r=>Math.abs(r.delta)>epsilon && (r.open || r.estimated || r.uncertain));
      if (entry.amount===0) entry.estimated=false;
      if (group) {
        entry.source=group.c.total!=null ? '品类总价' :
          group.c.mean?.mode==='full' ? '均价 × '+group.n+' 件'+(group.open?'（最少候选）':'') :
          group.c.count!=null ? '共 '+group.c.count+' 件' : '共 '+group.c.tiles+' 格';
      }
      return entry;
    });
    const known=parts.filter(p=>p.amount!=null);
    const counted=known.filter(p=>p.count!=null);
    const partial=known.some(p=>p.count==null || p.minCount);
    // An uncounted category with a known price cannot turn the others' zero
    // or estimated counts into an exact (or minimum) combined quantity.
    const minimum=sum(counted,p=>p.approxCount ? p.seen+p.marked : p.count);
    const count=partial ? (minimum || null) : counted.length ? sum(counted,p=>p.count) : null;
    return {parts,count,minCount:partial,approxCount:!partial && counted.some(p=>p.approxCount),
      amount:known.length ? sum(known,p=>p.amount) : null,estimated:known.some(p=>p.estimated)};
  }

  function mount({workspace,money,catalog,config,onExamples}, form, recall, clear) {
    const data = book();
    const panel = document.createElement('aside');
    panel.id = 'round-panel';
    panel.setAttribute('aria-label','本局汇总');
    panel.innerHTML = '<div class="round-head"><h2>本局已知货值</h2><button type="button" data-round-clear>清空本局</button></div>'+
      '<section class="round-result" aria-live="polite" hidden>'+
        '<div><b>已知合计</b><strong data-round-amount></strong></div>'+
        '<div class="round-formula"><span>已见物品<b data-round-base></b></span><span>线索净增<b data-round-net></b></span></div>'+
        '<small class="round-alert"></small></section>'+
      '<div class="round-body"></div><small class="round-note">只算已见物品和已读线索。换局请先清空，结算记录保留。</small>';
    const summary = panel.querySelector('.round-result');
    workspace.append(panel);
    const scroll = panel.querySelector('.round-body');
    const opening = global.Opening.mount(scroll,{catalog,config},draw);
    const body = add(scroll,'div','','round-clues');
    panel.querySelector('[data-round-clear]').onclick = clear;
    function add(parent,tag,text,cls) {
      const node = document.createElement(tag);
      if (cls) node.className = cls;
      node.textContent = text;
      parent.append(node);
      return node;
    }

    // Keep all six category amounts visible when the evidence list is scrolled.
    const focus=add(summary,'details','','focus-summary');
    const caption=add(focus,'summary');
    const title=add(caption,'span','','focus-title');
    add(title,'b','六类小计');
    const totalCount=add(title,'span','—','focus-count');
    totalCount.dataset.focusCountTotal='';
    const readyTotal=add(title,'span','','focus-tiles');
    readyTotal.dataset.focusTilesTotal='';
    const subtotal=add(title,'strong','—');
    subtotal.dataset.focusTotal='';
    const columns=add(caption,'span','','focus-columns');
    const fields=focusTypes.map(type=>{
      const part=add(columns,'span');
      const label=add(part,'span','','focus-label');
      const name=add(label,'span',categories[type].slice(0,2),'focus-name');
      add(name,'span',categories[type].slice(2),'focus-name-tail');
      name.title=categories[type];
      const count=add(label,'span','—','focus-count');
      count.dataset.focusCount=String(type);
      const badge=add(label,'span','','focus-ready');
      badge.dataset.focusReady=String(type);
      const values=add(part,'span','','focus-values');
      const amount=add(values,'b','—');
      amount.dataset.focusCategory=String(type);
      const tiles=add(values,'span','','focus-tiles');
      tiles.dataset.focusTiles=String(type);
      return {type,label,amount,count,badge,tiles};
    });
    const overview=add(caption,'span','','focus-reveals');
    overview.dataset.focusReveals='';
    const breakdown=add(focus,'div','','focus-breakdown');
    const displayPart=entry=>entry?.amount==null ? '—' :
      (entry.estimated ? '约 '+priceText(entry.amount) : money(Math.round(entry.amount)));
    function showCount(node,entry) {
      const prefix=entry?.minCount ? '≥' : entry?.approxCount ? '约' : '';
      const unknown=entry?.count==null;
      node.textContent=unknown ? '—' : prefix+entry.count+' 件';
      node.classList.toggle('is-unknown',unknown);
      node.title=unknown ? '件数未知' : entry.minCount ? '已确认的最少件数' :
        entry.approxCount ? '按当前线索估算的件数' : '已计入小计的件数';
    }
    function showCategories(result) {
      const totals=result.focus;
      focus.hidden=!!result.warning && !totals;
      subtotal.textContent=displayPart(totals);
      showCount(totalCount,totals);
      const flags=data.revealed;
      const tagged=data.identified.filter(t=>!flags.includes(t));
      const active=t=>result.shown?.has(t);
      const list=ids=>ids.map(t=>categories[t].slice(0,2)+(data.inferred(t)?'（推断）':'')).join('、');
      const pending=flags.filter(t=>!active(t));
      overview.hidden=!pending.length && !tagged.length;
      overview.textContent=[tagged.length ? '仅标品类　'+list(tagged) : '',
        pending.length ? '待核对　'+list(pending) : ''].filter(Boolean).join(' · ');
      overview.title=[...pending.map(t=>categories[t]+' · '+data.revealSource(t)),
        ...tagged.map(t=>categories[t]+' · 线索记录，仅标明品质与品类')].join('\n');
      breakdown.replaceChildren();
      // Count the same distinct rectangles as the category subtotal, never
      // the estimated area of a clue or an unresolved dashed marker.
      const complete=result.warning ? [] : totals?.parts.filter(p=>active(p.type)) || [];
      readyTotal.hidden=complete.length<2;
      const uncertain=complete.some(p=>data.inferred(p.type));
      readyTotal.textContent=readyTotal.hidden ? '' :
        (uncertain?'已齐?':'已齐')+' '+sum(complete,p=>p.tiles)+' 格';
      readyTotal.title=complete.map(p=>p.label+' '+p.tiles+' 格').join('、');
      fields.forEach(({type,label,amount:field,count,badge,tiles},index)=>{
        const entry=totals?.parts[index];
        showCount(count,entry);
        const inferred=data.inferred(type);
        const ready=!!entry && !result.warning && !!active(type);
        badge.hidden=!ready;
        badge.textContent=ready ? (inferred?'已齐?':'已齐') : '';
        tiles.hidden=!ready;
        tiles.textContent=ready ? entry.tiles+' 格' : '';
        tiles.title=ready ? categories[type]+'已见 '+entry.seen+' 件，共占 '+entry.tiles+' 格' : '';
        badge.title=ready ? categories[type]+'轮廓已齐 · '+entry.tiles+' 格 · '+data.revealSource(type)+'，展开小计可修正' : '';
        badge.classList.toggle('is-inferred',inferred);
        label.classList.toggle('has-ready',ready);
        label.classList.toggle('is-long',inferred || count.textContent.length>3);
        field.textContent=displayPart(entry);
        field.classList.toggle('is-unknown',entry?.amount==null);
        if (!entry) return;
        const line=add(breakdown,'div');
        add(line,'b',entry.label);
        const facts=[];
        if (entry.seen) facts.push('已见 '+entry.seen+' 件 / '+entry.tiles+' 格');
        if (entry.marked) facts.push('另含虚线 '+entry.marked+' 件');
        if (entry.inferred) facts.push('按候选推断 '+entry.inferred+' 件');
        if (entry.source) facts.push(entry.source);
        else if (entry.clues) facts.push(entry.clues+' 组品类线索已扣重');
        const checked=flags.includes(entry.type);
        if (checked) facts.unshift(data.revealSource(entry.type));
        if (checked && !active(entry.type)) facts.push('待核对完整棋盘');
        const labeled=tagged.includes(entry.type);
        if (labeled) facts.unshift(result.identified.has(entry.type) ? '仅标品类' : '品类待核对');
        const note=add(line,'span',facts.join(' · ') || '暂无明确品类信息');
        if (!checked && data.hasLabels(entry.type)) {
          const toggle=add(note,'button',labeled?'取消标记':'恢复品类标记','plain-link');
          toggle.type='button';
          toggle.dataset.focusLabel=entry.type;
          toggle.title=(labeled?'取消':'恢复')+'本局'+entry.label+'的品类排除';
          toggle.onclick=()=>{data.setLabels(entry.type,!labeled);draw();};
        }
        const status=!active(entry.type) ? '待核对' : inferred ? '推断已齐' : '已看全';
        const toggle=add(line,'button',checked ? status : '未看全','focus-toggle');
        toggle.classList.toggle('is-inferred',inferred);
        toggle.type='button';
        toggle.dataset.focusReveal=entry.type;
        toggle.setAttribute('aria-pressed',String(checked));
        toggle.setAttribute('aria-label',entry.label+'轮廓已看全');
        toggle.title=(checked || data.manual(entry.type) ? data.revealSource(entry.type)+' · ' : '')+
          (checked ? '点击取消整类标记' : '确认已看到该类全部轮廓');
        toggle.onclick=()=>{
          data.setRevealed(entry.type,!checked);
          draw();
          breakdown.querySelector('[data-focus-reveal="'+entry.type+'"]').focus({preventScroll:true});
        };
      });
      add(breakdown,'p','仅标品类时，其他未知轮廓会排除该类，虚线仍可参与线索估价。轮廓已齐后不再补估，推断可手动修正。清空本局会重置标记。');
    }

    const signed=v=>Math.abs(v)<epsilon ? '0 万' : (v>0 ? '＋' : '−')+priceText(Math.abs(v));
    function draw() {
      const result=combine(opening.current,data.groups.values(),{catalog,config,universal:true,
        revealed:data.revealed,identified:data.identified,events:data.events,rounding:form.elements.rounding.value});
      const {base,net,rows,amount,warning}=result;
      onExamples?.(result.examples || []);
      opening.preview(result.board);
      const any=!!opening.current || result.notes.length>0 || rows.length>0 || data.revealed.length>0 || focusTypes.some(data.hasLabels);
      summary.hidden=!any;
      showCategories(result);
      summary.classList.toggle('is-warning',!!warning);
      summary.querySelector('[data-round-amount]').textContent=warning ? '待核对' :
        result.hasValue ? ((rows.length || result.board?.lots.some(g=>g.goods.some(i=>i.price!==g.goods[0].price)))
          ? '约 ' : '')+priceText(amount) : '—';
      summary.querySelector('[data-round-base]').textContent=(result.board || opening.current)?.count ? priceText(base) : '—';
      summary.querySelector('[data-round-net]').textContent=warning ? '暂不合计' : rows.length ? signed(net) : '—';
      const tips=[];
      if (warning) tips.push(warning);
      else {
        if (result.unpriced) tips.push(result.unpriced+' 组待核对，暂未计入。');
        const covered=rows.filter(r=>r.countCovered && r.c.count>0);
        if (covered.length) tips.push(covered.map(r=>name(r.c)+' '+r.c.count+' 件').join('、')+'已齐，新增 0 万。');
        const absorbed=rows.filter(r=>r.categoriesCovered);
        if (absorbed.length) tips.push(absorbed.map(r=>name(r.c)).join('、')+'已计入各品类，新增 0 万。');
        if (rows.some(r=>r.open && r.delta)) tips.push('均价多解，暂按最少件数。');
        if (rows.some(r=>r.estimated && r.delta) || rows.some(r=>r.explanation?.includes('已计部分约')))
          tips.push('件数、占格和交叉线索按样本估算。');
      }
      summary.querySelector('.round-alert').textContent=tips.join(' ');
      body.replaceChildren();
      for (const {e,title,text} of result.notes) {
        const item=add(body,'article','','round-item');
        const line=add(item,'div','','round-line');
        add(line,'b',title);
        const remove=add(line,'button','×','round-remove');
        remove.title='移除'+title;
        remove.setAttribute('aria-label',remove.title);
        remove.onclick=()=>{data.removeEvent(e);draw();};
        add(item,'small',text);
      }
      if (!rows.length && result.notes.length) return;
      if (!rows.length) {
        add(body,'p',opening.current ? '等待新线索' : '等待棋盘和文字线索','round-empty');
        add(body,'small',opening.current ? '打开「已有线索 → 记录」，读到的金额会自动扣重。' :
          '开启自动识别或导入游戏截图。未揭示的位置留空。');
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
            const source=r.exactCount ? '已见' : r.open ? '最少' : c.pick ? '手选' : '按';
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
      const changed=opening.ingest(result.board,automatic);
      // Never ingest the new screen's text into a conflicting board.
      const update = opening.current?.problem ? {changed:false,newest:false} : data.ingest(result,automatic);
      if (changed) update.changed=true;
      if (update.changed) draw();
      return update;
    }};
  }
  global.RoundSummary = {mount,book,partition,assess,totals,combine};
  if (typeof module !== 'undefined' && module.exports) module.exports = global.RoundSummary;
})(globalThis);
