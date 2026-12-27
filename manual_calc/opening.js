(function(global) {
  'use strict';

  // Universal play uses the entire catalogue. Legacy callers may still request the collection projection.
  function estimate(board, {catalog,config,universal=false}) {
    const groups = new Map(), used = new Set(), seen = new Set();
    let missing = 0, overlap = false;
    for (const loc of board.items) {
      const {row,col,w,h,kind,rarity,item_id} = loc;
      if ((!universal && kind!==1) || loc.partial || !w || !h || row < 0 || col < 0 ||
          row+h>10 || col+w>12 || (board.covered && col+w>10)) continue;
      const cells = Array.from({length:w*h},(_,i)=>(row+Math.floor(i/w))*12+col+i%w);
      const key = [kind,w,h,rarity,item_id].join('/');
      const placement = [row,col,key].join('/');
      if (seen.has(placement)) continue;
      seen.add(placement);
      if (cells.some(c=>used.has(c))) { overlap=true; continue; }
      if (!groups.has(key)) {
        const pool = catalog.filter(i=>(kind==null || i.type===kind) && i.width===w && i.height===h &&
          (rarity==null || i.rarity===rarity) && (!item_id || i.id===item_id));
        const model = global.CatalogTabs.modelDistribution(pool,config);
        if (!model) { missing++; continue; }
        const goods = pool.map(i=>({...i,p:model.probabilities.get(i.id)})).sort((a,b)=>b.p-a.p);
        groups.set(key,{kind,rarity,w,h,goods,mean:model.mean,places:[]});
      }
      cells.forEach(c=>used.add(c));
      groups.get(key).places.push({row,col});
    }
    const lots = [...groups.values()];
    const visible = lots.reduce((s,g)=>s+g.mean*g.places.length,0);
    const count = lots.reduce((n,g)=>n+g.places.length,0);
    const complete = !universal && !board.covered && !missing && !overlap && count>0;
    return {lots,count,visible,tiles:used.size,missing,overlap,complete,universal};
  }

  function matches(i,c) {
    return (!c.category || i.type===+c.category) && (!c.quality || i.rarity===+c.quality)
      && global.CatalogTabs.matchesShape(i,c.shape);
  }

  // An unknown grade contributes probability, but is only a hard constraint
  // when every candidate for that outline belongs to the clue's scope.
  function bounds(m,c) {
    let count=0,tiles=0,maxCount=0,maxTiles=0,minimum=0,maximum=0;
    for (const g of m?.lots || []) {
      const n=g.places.length, area=g.w*g.h*n;
      const prices=g.goods.filter(i=>matches(i,c)).map(i=>i.price);
      if (!prices.length) continue;
      maxCount+=n;
      maxTiles+=area;
      maximum+=Math.max(...prices)*n;
      if (prices.length===g.goods.length) {
        count+=n;
        tiles+=area;
        minimum+=Math.min(...prices)*n;
      }
    }
    return {count,tiles,maxCount,maxTiles,minimum,maximum,exhaustive:!!m?.complete && c.category==='1'};
  }

  // A price for exactly the visible lots conditions their grade probabilities.
  // Keep one column per physical outline, including repeated shapes. The forward
  // sums and backward pass give expected counts without enumerating all layouts.
  function condition(m,c,total) {
    const lots=[];
    for (const g of m.lots) {
      const goods=g.goods.filter(i=>matches(i,c));
      if (!goods.length) continue;
      if (goods.length!==g.goods.length) return null;
      for (const _ of g.places) lots.push(goods);
    }
    const prefix=[new Map([[0,1]])];
    let budget=400000; // keep OCR responsive on unusually large groups
    for (const goods of lots) {
      const last=prefix[prefix.length-1], next=new Map();
      budget-=last.size*goods.length;
      if (budget<0) return null;
      for (const [s,p] of last) for (const i of goods) {
        const v=s+i.price;
        if (v<=total) next.set(v,(next.get(v)||0)+p*i.p);
      }
      prefix.push(next);
    }
    const mass=prefix[lots.length].get(total);
    if (!mass) return false;
    const counts=new Map();
    let suffix=new Map([[total,1]]);
    for (let j=lots.length-1;j>=0;j--) {
      const prev=new Map();
      for (const [s,p] of prefix[j]) for (const i of lots[j]) {
        const q=suffix.get(s+i.price);
        if (!q) continue;
        prev.set(s,(prev.get(s)||0)+i.p*q);
        counts.set(i,(counts.get(i)||0)+p*i.p*q/mass);
      }
      suffix=prev;
    }
    return counts;
  }

  function conflict(m,clues) {
    if (!m) return '';
    if (m.problem) return m.problem+'。已保留原盘，核对后手动重读，换局请先清空。';
    if (m.overlap) return '有轮廓占用了同一格，请重新识别。';
    for (const c of clues) {
      if (!m.universal && c.category==='4') continue;
      const {count,tiles,maxCount,maxTiles,minimum,maximum,exhaustive}=bounds(m,c);
      for (const [seen,limit,reported,unit] of [[count,maxCount,c.count,'件'],[tiles,maxTiles,c.tiles,'格'],
                                               [minimum,maximum,c.total,'原币']]) {
        if (reported==null || (reported>=seen && (!exhaustive || reported<=limit))) continue;
        const subject=[global.CatalogTabs.rarities[c.quality],global.CatalogTabs.types[c.category],
          c.shape?.replace('x','×').replace(/^a(\d+)$/,'$1格')].filter(Boolean).join(' · ') || '全箱';
        const range=exhaustive && limit!==seen ? seen+'～'+limit : (exhaustive ? '' : '至少 ')+seen;
        return subject+'在棋盘上应有 '+range+' '+unit+'，文字线索为 '+reported+' '+unit+'。请核对轮廓或移除误读线索。';
      }
    }
    return '';
  }


  const pos = i => i.row*12+i.col;
  const rect = i => [i.row,i.col,i.w,i.h].join('/');
  const marker = i => 'hint/'+pos(i);
  const label = i => (i.row+1)+' 行 '+(i.col+1)+' 列';
  const tags = ['kind','rarity','item_id'];
  const fits = (g,i) => g.width===i.w && g.height===i.h &&
    (i.kind==null || g.type===i.kind) && (i.rarity==null || g.rarity===i.rarity) &&
    (!i.item_id || g.id===i.item_id);
  const covers = (i,h) => i.row<=h.row && i.col<=h.col &&
    i.row+i.h>h.row && i.col+i.w>h.col;
  const intersects = (i,j) => i.row<j.row+j.h && j.row<i.row+i.h &&
    i.col<j.col+j.w && j.col<i.col+i.w;
  const incompatible = (a,b) => tags.some(k=>a[k]!=null && b[k]!=null && a[k]!==b[k]);
  const merge = (a,b) => {
    const r={...a};
    for (const k of tags) if (b[k]!=null) r[k]=b[k];
    return r;
  };
  const byPos = (a,b) => pos(a)-pos(b);
  const validPosition = i => Number.isInteger(i.row) && Number.isInteger(i.col) &&
    i.row>=0 && i.row<10 && i.col>=0 && i.col<12;
  const validShape = i => Number.isInteger(i.w) && Number.isInteger(i.h) &&
    i.w>=1 && i.h>=1 && i.row+i.h<=10 && i.col+i.w<=12;

  // A dashed cell is a tentative top-left corner. The overlay may hide two
  // columns, but it is never a wall. Keep the scanner's evidence untouched.
  function fitHints(m,pools) {
    const blocks=[...m.raw,...m.hints.map(h=>({...h,w:1,h:1}))];
    const entries=m.hints.map((h,k)=>{
      const others=blocks.filter(b=>pos(b)!==pos(h));
      const shapes=new Map();
      for (const i of pools[k]) {
        const key=i.width+'×'+i.height;
        if (!shapes.has(key)) {
          const r={...h,w:i.width,h:i.height};
          shapes.set(key,validShape(r) && !others.some(b=>intersects(r,b)) ? r : null);
        }
      }
      const options=[...shapes.values()].filter(Boolean);
      const limits=[];
      for (const [dr,dc,side] of [[0,1,'右侧'],[1,0,'下方']]) {
        const next={row:h.row+dr,col:h.col+dc};
        const wall=others.find(b=>covers(b,next));
        if (!validPosition(next)) limits.push(side+'到边界');
        else if (wall) limits.push(side+'被'+(global.CatalogTabs.types[wall.kind] || '其他物品')+'挡住');
      }
      return {options,limits};
    });
    // Two rectangles can intersect away from both anchors. Eliminate a
    // size only if no non-overlapping size remains at a neighbouring anchor.
    let changed;
    do {
      changed=false;
      for (const a of entries) for (const b of entries) {
        if (a===b || !a.options.length || !b.options.length) continue;
        const kept=a.options.filter(r=>b.options.some(s=>!intersects(r,s)));
        if (kept.length===a.options.length) continue;
        if (!kept.length) return null; // inconsistent observations, don't guess
        a.options=kept;
        a.limits.push('需避开相邻虚线的轮廓');
        changed=true;
      }
    } while (changed);
    return entries;
  }

  // Keep evidence by physical position. A record overlay, unchanged frame or
  // a less informative reveal cannot erase a previously established identity.
  function tracker(context) {
    const {catalog}=context;
    let items=[], hints=[], covered=false, fullSeen=false, problem='', ignored=new Set(), manual=new Map();
    const possible = i => catalog.some(g=>fits(g,i));
    const make = i => ({row:i.row,col:i.col,w:i.w,h:i.h,kind:i.kind??null,
      rarity:i.rarity??null,item_id:i.item_id??null});
    function combine(a,b) {
      if (manual.has(rect(a))) return a;
      if (incompatible(a,b)) {
        // A securely identified product is stronger than a class-glyph guess.
        if (a.item_id && !b.item_id) return a;
        if (!a.item_id && b.item_id && possible(b) &&
            (a.rarity==null || a.rarity===b.rarity)) return b;
        return null;
      }
      const joined=merge(a,b);
      return possible(joined) ? joined : null;
    }
    function current() {
      const valued=items.map(i=>manual.get(rect(i)) || i);
      const m=estimate({items:valued},{...context,universal:true});
      const raw=valued.map(i=>({...i,manual:manual.has(rect(i))}));
      const excluded=raw.filter(i=>!possible(i));
      return {...m,raw,excluded,hints,covered,fullSeen,problem,ignored:ignored.size};
    }
    function ingest(board,automatic=false) {
      if (!board?.items?.length) return false;
      const next=items.slice(), marks=hints.slice(), omits=new Set(ignored);
      const same=JSON.stringify([items,hints,covered,problem,ignored.size]);
      let issue='';
      const incoming=board.items.filter(i=>validPosition(i) &&
        (!board.covered || i.col+(i.partial?1:i.w)<=10));
      for (const i of incoming) {
        if (i.partial || !validShape(i)) continue;
        const fresh=make(i);
        if (automatic && omits.has(rect(i))) continue;
        if (!automatic) omits.delete(rect(i));
        const clash=next.find(a=>intersects(a,i) && rect(a)!==rect(i));
        if (clash) {issue=label(clash)+' 和 '+label(i)+' 的轮廓重叠'; break;}
        const at=next.findIndex(a=>rect(a)===rect(i));
        let merged=at<0 ? fresh : combine(next[at],fresh);
        if (!merged && at>=0 && !possible(next[at]) && possible(fresh)) merged=fresh;
        if (!merged && at>=0 && !possible(fresh)) continue;
        if (!merged) {issue=label(i)+' 的品类或品质发生冲突'; break;}
        // A hint from a previous frame can narrow a newly revealed rectangle;
        // prefer a complete item when an old dashed mark is inconsistent.
        for (let j=marks.length-1;j>=0;j--) if (covers(merged,marks[j])) {
          merged=combine(merged,marks[j]) || merged;
          marks.splice(j,1);
        }
        if (at<0) next.push(merged);
        else next[at]=merged;
      }
      if (issue) {
        if (problem===issue) return false;
        problem=issue;
        return true; // The incoming frame was not committed, even partially.
      }
      // Forget a stray mark only on positive evidence that this very cell
      // is blank. A missing detection, a covered journal or a partial scan
      // must not erase an earlier reveal, nor can a blank remove a solid.
      if (!board.covered && board.emptyCells?.length &&
          next.every(a=>incoming.some(b=>!b.partial && rect(a)===rect(b)))) {
        const empty=new Set(board.emptyCells);
        for (let k=marks.length-1;k>=0;k--) if (empty.has(pos(marks[k]))) marks.splice(k,1);
      }
      for (const i of incoming) {
        if (!i.partial || (i.kind==null && i.rarity==null)) continue;
        if (automatic && omits.has(marker(i))) continue;
        if (!automatic) omits.delete(marker(i));
        const hint={row:i.row,col:i.col,kind:i.kind??null,rarity:i.rarity??null};
        const index=next.findIndex(a=>covers(a,i));
        if (index>=0) {
          next[index]=combine(next[index],hint) || next[index];
        } else {
          const j=marks.findIndex(a=>pos(a)===pos(i));
          if (j<0) marks.push(hint);
          else if (!incompatible(marks[j],hint)) marks[j]=merge(marks[j],hint);
        }
      }
      items=next.sort(byPos);
      hints=marks.sort(byPos);
      ignored=omits;
      covered=!!board.covered;
      if (!covered && incoming.some(i=>!i.partial && validShape(i))) fullSeen=true;
      // Only an explicit re-read or a full coherent board clears a conflict.
      if (!automatic || (!covered && items.length && items.every(a=>
          incoming.some(b=>!b.partial && rect(a)===rect(b))))) problem='';
      return same!==JSON.stringify([items,hints,covered,problem,ignored.size]);
    }
    function remove(loc) {
      if (loc.inferredOutline || !loc.w) {
        hints=hints.filter(a=>pos(a)!==pos(loc));
        ignored.add(marker(loc));
        return;
      }
      const id=rect(loc);
      items=items.filter(a=>rect(a)!==id);
      manual.delete(id);
      ignored.add(id);
      problem='';
    }
    function pin(loc,id) {
      const key=rect(loc), item=items.find(a=>rect(a)===key);
      if (!item) return false;
      if (!id) {manual.delete(key);return true;}
      const found=catalog.find(g=>g.id===id && g.width===item.w && g.height===item.h);
      if (!found) return false;
      manual.set(key,{...item,item_id:found.id,kind:found.type,rarity:found.rarity});
      return true;
    }
    function reset() {items=[];hints=[];problem='';covered=fullSeen=false;ignored.clear();manual.clear();}
    return {ingest,current,reset,remove,pin};
  }

  function mount(host,context,onEdit) {
    const {types,rarities}=global.CatalogTabs;
    const abbr=['音','藏','战','工','珠','日'];
    const grade=['红','金','紫','蓝','绿'];
    const state=tracker(context);
    const add=(parent,tag,text='',cls='')=>{
      const el=document.createElement(tag);
      if (cls) el.className=cls;
      el.textContent=text;
      parent.append(el);
      return el;
    };
    const action=(parent,text,cls,onClick)=>{
      const el=add(parent,'button',text,cls);
      el.type='button';
      el.onclick=onClick;
      return el;
    };
    const wan=value=>(value/10000).toLocaleString('zh-CN',{maximumFractionDigits:2})+' 万';
    const percent=p=>p<.0001 ? '<0.01%' : (p*100).toLocaleString('zh-CN',{maximumFractionDigits:2})+'%';
    const name=i=>i.name || i.candidates?.[0]?.name || i.id;
    const desc=i=>[rarities[i.rarity],types[i.kind],i.w ? i.w+'×'+i.h : '局部'].filter(Boolean).join(' · ');
    const describe=(loc,g)=>{
      if (!loc.inferredOutline) return desc(loc);
      const one=key=>g.goods.every(i=>i[key]===g.goods[0][key]) ? g.goods[0][key] : null;
      return desc({...loc,kind:one('type'),rarity:one('rarity')})+' · 推断';
    };
    const card=add(host,'section','','live-board');
    let paused=false;
    let last=null, preview=null, selected='', listing=false, expanded=false;
    function edit() {last=state.current();onEdit();}
    function choose(key) {selected=selected===key ? '' : key;expanded=false;render();}
    function goods(parent,g) {
      const grid=add(parent,'div','','opening-goods live-goods');
      for (const h of ['候选物品','标价','概率','贡献']) add(grid,'b',h);
      for (const item of g.goods.slice(0,expanded?undefined:5)) {
        const p=add(grid,'span');
        const img=add(p,'img');
        img.src=global.AuctionData.icons[item.id];
        img.alt='';
        add(p,'span',name(item));
        add(grid,'span',wan(item.price));
        add(grid,'span',percent(item.p));
        add(grid,'span',wan(item.price*item.p));
      }
      if (g.goods.length>5) action(parent,expanded?'收起候选':'查看全部 '+g.goods.length+' 款','plain-link',
        ()=>{expanded=!expanded;render();});
      if (g.goods.length>1) add(parent,'small','同条件下各款标价 × 估计概率，相加约 '+wan(g.mean)+'。');
    }
    function filteredTypes(g) {
      if (!g?.reasons?.length) return '';
      const remaining=[...new Set(g.goods.map(i=>types[i.type].slice(0,2)))].join('、');
      const sizes=g.originalCount>g.goods.length ? '从 '+g.originalCount+' 款中筛出 '+g.goods.length+' 款，' : '';
      return g.reasons.join('，')+'。'+sizes+'按'+remaining+'估价。';
    }
    function detail(parent,loc,g) {
      const el=add(parent,'section','','live-detail');
      const head=add(el,'div','','live-row');
      add(head,'b',label(loc)+' · '+describe(loc,g));
      const close=action(head,'×','round-remove',()=>choose(rect(loc)));
      close.setAttribute('aria-label','关闭格子详情');
      if (g) {
        const line=add(el,'div','','live-row');
        add(line,'span',loc.inferredOutline?'虚线推断':loc.manual?'手动指定':loc.item_id?'图标匹配':
          g.reasons?.length?'线索筛选':g.goods.length===1?'目录唯一':'轮廓估价');
        add(line,'b',(g.goods.length>1?'约 ':'')+wan(g.mean),'live-price');
        if (g.geometry) {
          const prices=g.goods.map(i=>i.price), lo=Math.min(...prices), hi=Math.max(...prices);
          const range=lo===hi ? '' : '尺寸已定，'+g.goods.length+' 款候选的标价为 '+wan(lo)+'～'+wan(hi)+'。';
          add(el,'small',g.geometry+range,'live-filter');
        }
        if (g.reasons?.length) add(el,'small',filteredTypes(g),'live-filter');
        goods(el,g);
      } else if (!loc.w) {
        add(el,'small',loc.sizes?.length ? '可放 '+loc.sizes.join('、')+'，未单独计价。' :
          '轮廓未定，未单独计价。');
      } else add(el,'small','与目录不符，当前没有计入。','warn');
      if (loc.inferredOutline || !loc.w) {
        action(el,'忽略这条虚线','ignore-lot',()=>{state.remove(loc);selected='';edit();});
        return;
      }
      const actions=add(el,'div','','correct-lot');
      const list=add(actions,'select');
      list.setAttribute('aria-label','更正此位置的物品');
      list.add(new Option(loc.manual?'恢复自动识别':'手动指定同尺寸物品',''));
      const candidates=context.catalog.filter(i=>i.width===loc.w && i.height===loc.h)
        .sort((a,b)=>Number(fits(b,loc))-Number(fits(a,loc)) || b.price-a.price);
      for (const i of candidates) list.add(new Option(grade[i.rarity]+' · '+name(i)+' · '+wan(i.price),i.id));
      if (loc.manual) list.value=loc.item_id;
      list.onchange=()=>{state.pin(loc,list.value);edit();};
      action(actions,'忽略此物品','ignore-lot',()=>{state.remove(loc);selected='';edit();});
    }
    function render() {
      const m=preview || last;
      card.replaceChildren();
      const header=add(card,'div','','live-row live-title');
      add(header,'b','已见棋盘');
      add(header,'span',m ? m.count+' 件 · '+m.tiles+' 格计价' : '12 × 10');
      const plane=add(card,'div','','board-grid');
      plane.setAttribute('aria-label','富豪场已知棋盘，点选计价物品查看明细，斜纹为推断轮廓');
      const byCell=new Map();
      for (const g of m?.lots || []) for (const place of g.places) byCell.set(pos(place),g);
      const selectedLot=m?.raw.find(i=>rect(i)===selected) || m?.hints.find(i=>marker(i)===selected);
      if (!selectedLot) selected='';
      function locate(el,i) {
        el.style.gridColumn=(i.col+1)+' / span '+(i.w||1);
        el.style.gridRow=(i.row+1)+' / span '+(i.h||1);
      }
      for (const i of m?.raw || []) {
        const g=byCell.get(pos(i));
        const title=label(i)+' · '+describe(i,g)+(g?' · '+wan(g.mean):' · 待核对')+
          (g?.geometry ? '\n'+g.geometry : '')+(g?.reasons?.length ? '\n'+filteredTypes(g) : '');
        const cell=action(plane,'','grid-lot tile-'+(i.rarity??'plain'),()=>choose(rect(i)));
        cell.dataset.cell=String(pos(i));
        cell.setAttribute('aria-label',title);
        cell.title=title;
        cell.setAttribute('aria-pressed',String(selected===rect(i)));
        locate(cell,i);
        if (!g) {cell.textContent='!';cell.classList.add('tile-invalid');}
        else if (i.item_id) {
          const img=add(cell,'img');
          img.src=global.AuctionData.icons[i.item_id];
          img.alt=name(g.goods[0]);
        } else {
          const inferred=i.kind==null && (g.geometry || g.reasons?.length) && g.goods.every(v=>v.type===g.goods[0].type);
          const guessed=i.w>=3 ? types[g.goods[0].type].slice(0,2)+'（推）' : abbr[g.goods[0].type]+'?';
          add(cell,'b',inferred ? guessed : i.kind==null ? grade[i.rarity] || '?' :
            (i.w>1 && i.h>1 && i.w>=3 ? types[i.kind] : abbr[i.kind]));
          if (i.h>1 && i.w>1) add(cell,'span',(g.goods.length>1?'≈':'')+wan(g.mean).replace(' ',''));
        }
        if (i.inferredOutline) {
          cell.classList.add('tile-inferred');
          if (i.w===1 && i.h===1) {
            cell.classList.add('inferred-single');
            add(cell,'span','1格');
          }
        }
        if (i.manual) cell.classList.add('tile-pinned');
      }
      for (const i of m?.hints || []) {
        const cell=action(plane,abbr[i.kind] || grade[i.rarity] || '?','grid-hint tile-'+(i.rarity??'plain'),
          ()=>choose(marker(i)));
        cell.setAttribute('aria-pressed',String(selected===marker(i)));
        const sizes=i.sizes?.length ? ' · 可放 '+i.sizes.join('、') :
          i.sizes ? ' · 暂无匹配轮廓，请核对' : '';
        cell.title=label(i)+' · '+desc(i)+sizes+'，未单独计价';
        cell.setAttribute('aria-label',cell.title);
        locate(cell,i);
      }
      if (!m?.raw.length && !m?.hints.length) add(plane,'span','等待棋盘画面','grid-prompt');
      const foot=add(card,'div','','live-row board-legend');
      const locked=m?.lots.reduce((a,g)=>a+(g.goods.every(i=>i.price===g.goods[0].price)?g.places.length:0),0)||0;
      add(foot,'span',m?.count ? '定价 '+locked+' 件 · 估价 '+(m.count-locked)+' 件' : '虚线尺寸未定，暂不单独计价');
      if (m?.raw.length) {
        const toggle=action(foot,listing?'收起明细':'逐件明细','plain-link',()=>{listing=!listing;render();});
        toggle.setAttribute('aria-expanded',String(listing));
      }
      if (m?.inferredCount || paused) {
        const row=add(card,'div','','live-row inferred-row');
        const text=paused ? '本局已暂停虚线推断' : '斜纹为已推定尺寸，已计入 '+m.inferredCount+' 件';
        add(row,'span',text);
        action(row,paused?'恢复推断':'暂停推断','plain-link',()=>{
          paused=!paused;
          edit();
        });
      }
      // Summarize priced red rectangles by position. Never show a red
      // item merely because it occurs in an estimate or a sample solution.
      const reds=m?.raw.filter(i=>i.rarity===0 && byCell.has(pos(i))) || [];
      if (reds.length) {
        const rows=add(card,'div','','board-reds');
        rows.setAttribute('aria-label','已计入棋盘的红色物品');
        for (const i of reds.slice().sort(byPos)) {
          const g=byCell.get(pos(i));
          const row=action(rows,'','red-lot',()=>choose(rect(i)));
          row.dataset.redItem=String(pos(i));
          row.setAttribute('aria-pressed',String(selected===rect(i)));
          const kind=g.goods.every(v=>v.type===g.goods[0].type) ? types[g.goods[0].type] : '品类未明';
          const caption=i.item_id ? name(g.goods[0]) : kind;
          const size=i.w+'×'+i.h+(i.inferredOutline?' 推定':'');
          const fixed=g.goods.every(v=>v.price===g.goods[0].price);
          const price=(fixed?'':'约 ')+wan(g.mean);
          add(row,'b','红','grade-0');
          add(row,'span',caption,'red-name');
          add(row,'span',size,'red-size');
          add(row,'strong',price);
          row.title=label(i)+' · '+caption+' · '+size+' · '+price+'，已计入棋盘';
          row.setAttribute('aria-label',row.title);
        }
      }
      const notes=[];
      if (m?.covered) notes.push('记录挡住右侧，保留已读到的物品。');
      if (m?.hints.length) notes.push(m.hints.length+' 个虚线格未单独计价。');
      if (m?.excluded.length) notes.push(m.excluded.length+' 件与目录不符，点叹号核对。');
      if (m?.ignored) notes.push('已忽略 '+m.ignored+' 件，手动识别可恢复。');
      if (notes.length) add(card,'small',notes.join(' '),m.excluded.length?'warn':'');
      if (selectedLot) detail(card,selectedLot,byCell.get(pos(selectedLot)));
      if (listing) {
        const list=add(card,'div','','live-list');
        for (const i of m?.raw || []) {
          const g=byCell.get(pos(i));
          const el=action(list,'','live-row',()=>choose(rect(i)));
          el.title=label(i)+' · '+describe(i,g);
          add(el,'span',(i.row+1)+','+(i.col+1)+'　'+(i.item_id && g ? name(g.goods[0]) : describe(i,g)));
          add(el,'b',g ? (g.goods.length>1?'≈ ':'')+wan(g.mean) : '未计');
        }
      }
    }
    render();
    return {
      get current(){return paused && last ? {...last,skipInference:true} : last;},
      // Keep inferred exclusions out of the tracker. Removing the clue
      // must restore the original probabilities, even in an open detail.
      preview(board) {
        preview=board || last;
        render();
      },
      ingest(board,automatic) {
        if (!state.ingest(board,automatic)) return false;
        last=state.current();
        return true;
      },
      reset(){state.reset();last=preview=null;paused=false;selected='';listing=false;expanded=false;render();}
    };
  }
  global.Opening = {estimate,mount,conflict,bounds,matches,condition,tracker,fitHints};
  if (typeof module!=='undefined' && module.exports) module.exports=global.Opening;
})(globalThis);
