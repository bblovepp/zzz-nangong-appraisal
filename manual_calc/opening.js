(function(global) {
  'use strict';

  // One snapshot per board. Repeated observations of the same rectangle are
  // never extra items, and text clue subtotals stay in their own partitions.
  function estimate(board, {catalog,config}) {
    const groups = new Map(), used = new Set(), seen = new Set();
    let missing = 0, overlap = false;
    for (const loc of board.items) {
      const {row,col,w,h,kind,rarity,item_id} = loc;
      if (loc.partial || !w || !h || kind == null || row < 0 || col < 0 ||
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
    const parts = [{label:'收藏',type:1},{label:'珠宝',type:4},{label:'其他可见',type:null}];
    for (const p of parts) {
      p.groups = [...groups.values()].filter(g=>p.type==null ? ![1,4].includes(g.kind) : g.kind===p.type);
      p.count = p.groups.reduce((n,g)=>n+g.places.length,0);
      p.sum = p.groups.reduce((s,g)=>s+g.mean*g.places.length,0);
    }
    const visible = parts.reduce((s,p)=>s+p.sum,0);
    const count = parts.reduce((n,p)=>n+p.count,0);
    // Completeness only affects clue validation and which snapshot to keep.
    // The displayed amount always comes from matched item groups alone.
    const complete = !board.covered && !missing && !overlap && count>0;
    return {parts,count,visible,tiles:used.size,missing,overlap,complete};
  }

  function conflict(m,clues) {
    if (m.overlap) return '有轮廓占用了同一格，请重新识别。';
    for (const c of clues) {
      if (c.count==null && c.tiles==null) continue;
      // Only the two types revealed by Nangong are exhaustive. Other scopes
      // can contain more items than the board has explicitly shown.
      const exhaustive=m.complete && !c.quality && ['1','4'].includes(c.category);
      let count=0, tiles=0;
      for (const p of m.parts) for (const g of p.groups) {
        if ((c.category && g.kind!==+c.category) ||
            (c.quality && !g.goods.every(i=>i.rarity===+c.quality)) ||
            !global.CatalogTabs.matchesShape(g.goods[0], c.shape)) continue;
        count+=g.places.length;
        tiles+=g.w*g.h*g.places.length;
      }
      for (const [seen,reported,unit] of [[count,c.count,'件'],[tiles,c.tiles,'格']]) {
        if (reported==null || (exhaustive ? seen===reported : seen<=reported)) continue;
        const subject=[global.CatalogTabs.rarities[c.quality],global.CatalogTabs.types[c.category],
          c.shape?.replace('x','×').replace(/^a(\d+)$/,'$1格')].filter(Boolean).join(' · ') || '全箱';
        return subject+'在棋盘识别到 '+seen+' '+unit+'，文字线索为 '+reported+' '+unit+'。请核对轮廓或移除误读线索。';
      }
    }
    return '';
  }

  function mount(host, context) {
    const {types,rarities,outlines} = global.CatalogTabs;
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
    let last=null, lastKey='', notice, warning, heading, amount, formula;
    function lot(parent,g,other) {
      const box=add(parent,'details','','opening-lot');
      const title=add(box,'summary');
      const shape=g.w+'x'+g.h;
      const name=(other ? types[g.kind]+' ' : '')+(rarities[g.rarity] ? rarities[g.rarity]+' ' : '')+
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
      const head=add(card,'div','','opening-price');
      heading=add(head,'span');
      amount=add(head,'strong');
      notice=add(card,'small','','warn');
      warning=add(card,'small','','warn');
      const parts=m.parts.filter(p=>p.count);
      const terms=parts.map(p=>wan(p.sum));
      formula=terms.length>1 ? add(card,'div',terms.join(' ＋ ')+' 万','opening-formula') : null;
      const details=add(card,'details','','opening-all');
      details.open=expanded;
      add(details,'summary','估价明细 · '+m.count+' 件占 '+m.tiles+' 格');
      add(details,'small','只计已识别的完整轮廓。点开看标价和概率，金额单位为万。');
      for (const p of parts) {
        const group=add(details,'div','','opening-part');
        const line=add(group,'div','','opening-line');
        add(line,'b',p.label+' · '+p.count+' 件');
        add(line,'strong',wan(p.sum)+' 万');
        for (const g of p.groups) lot(group,g,p.type==null);
      }
      add(card,'small','文字线索单独列出，避免重复计价。','opening-tip');
    }
    return {
      check(clues) {
        if (!last) return;
        const reason=conflict(last,clues);
        warning.textContent=reason;
        heading.textContent=reason ? '盘面与线索' : '已识别货值';
        amount.textContent=reason ? '待核对' : last.count ? '约 '+wan(last.visible)+' 万' : '暂无匹配';
        if (formula) formula.hidden=!!reason;
      },
      ingest(board) {
        if (!board) return false;
        const key=JSON.stringify(board);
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
        if (board.covered) notice.textContent='记录遮住右侧，先算完整可见的货物。收起记录即可识别整盘。';
        else if (m.missing) notice.textContent=m.missing+' 件与目录不符，仅合计已匹配的货物。';
        return true;
      },
      reset(){last=null;lastKey='';card.hidden=true;card.replaceChildren();}
    };
  }
  global.Opening = {estimate,mount,conflict};
  if (typeof module!=='undefined' && module.exports) module.exports=global.Opening;
})(globalThis);
