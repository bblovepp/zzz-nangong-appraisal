(function(global) {
  'use strict';

  // Discard non-collections before checking for overlaps or assigning values.
  function estimate(board, {catalog,config}) {
    const groups = new Map(), used = new Set(), seen = new Set();
    let missing = 0, overlap = false;
    for (const loc of board.items) {
      const {row,col,w,h,kind,rarity,item_id} = loc;
      if (kind!==1 || loc.partial || !w || !h || row < 0 || col < 0 ||
          row+h>10 || col+w>12 || (board.covered && col+w>10)) continue;
      const cells = Array.from({length:w*h},(_,i)=>(row+Math.floor(i/w))*12+col+i%w);
      const key = [kind,w,h,rarity,item_id].join('/');
      const placement = [row,col,key].join('/');
      if (seen.has(placement)) continue;
      seen.add(placement);
      if (cells.some(c=>used.has(c))) { overlap=true; continue; }
      if (!groups.has(key)) {
        const pool = catalog.filter(i=>i.type===kind && i.width===w && i.height===h &&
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
    const complete = !board.covered && !missing && !overlap && count>0;
    return {lots,count,visible,tiles:used.size,missing,overlap,complete};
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
    if (m.overlap) return '有轮廓占用了同一格，请重新识别。';
    for (const c of clues) {
      if (c.category==='4') continue;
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

  function mount(host, context) {
    const {rarities,outlines} = global.CatalogTabs;
    const names = new Map(outlines);
    const format = (v,n=2)=>v.toLocaleString('zh-CN',{maximumFractionDigits:n});
    const wan = v=>format(v/10000);
    const add = (node,tag,text='',cls='')=>{
      const el = document.createElement(tag);
      if(cls) el.className=cls;
      el.textContent=text;
      node.append(el);
      return el;
    };
    const card=add(host,'section','','opening');
    card.hidden=true;
    let last=null, lastKey='', notice;
    function lot(parent,g) {
      const box=add(parent,'details','','opening-lot');
      const title=add(box,'summary');
      const shape=g.w+'x'+g.h;
      const name=(rarities[g.rarity] ? rarities[g.rarity]+' ' : '')+
        names.get(shape)+' '+g.w+'×'+g.h;
      const n=g.places.length;
      add(title,'span',name);
      add(title,'b',n===1 ? wan(g.mean)+' 万' : format(g.mean/10000,3)+' × '+n+' ≈ '+wan(g.mean*n));
      add(box,'small',g.places.map(p=>(p.row+1)+'行'+(p.col+1)+'列').join('、')+' · 按左上角定位');
      const grid=add(box,'div','','opening-goods');
      for (const h of ['候选物品','标价','概率','贡献']) add(grid,'b',h);
      for (const i of g.goods) {
        const item=add(grid,'span');
        const img=add(item,'img');
        img.src=global.AuctionData.icons[i.id];
        img.alt='';
        add(item,'span',i.name);
        add(grid,'span',wan(i.price));
        add(grid,'span',i.p<.0001 ? '<0.01%' : format(i.p*100)+'%');
        add(grid,'span',wan(i.p*i.price));
      }
      add(box,'small','每款标价 × 条件概率，贡献相加为每件 '+wan(g.mean)+' 万。');
    }
    function render(m) {
      const expanded=card.querySelector('.opening-all')?.open ?? true;
      card.hidden=false;
      card.replaceChildren();
      notice=add(card,'small','','warn');
      const details=add(card,'details','','opening-all');
      details.open=expanded;
      add(details,'summary','收藏明细 · '+m.count+' 件占 '+m.tiles+' 格');
      for (const g of m.lots) lot(details,g);
    }
    return {
      get current(){return last;},
      ingest(board) {
        if (!board) return false;
        const items=board.items.filter(i=>i.kind===1);
        if (!items.length) return false;
        const key=JSON.stringify([board.covered,items]);
        const full=last?.complete;
        if (full && board.covered) {
          notice.textContent='记录遮挡右侧，沿用上次完整盘面。';
          return false;
        }
        if (key===lastKey) {
          if (full) notice.textContent='';
          return false;
        }
        const m=estimate(board,context);
        last=m;
        lastKey=key;
        render(m);
        if (board.covered) notice.textContent='记录遮住右侧，先算可见的完整收藏。';
        else if (m.missing) notice.textContent=m.missing+' 件与目录不符，仅计入匹配的收藏。';
        return true;
      },
      reset(){last=null;lastKey='';card.hidden=true;card.replaceChildren();}
    };
  }
  global.Opening = {estimate,mount,conflict,bounds,matches,condition};
  if (typeof module!=='undefined' && module.exports) module.exports=global.Opening;
})(globalThis);
