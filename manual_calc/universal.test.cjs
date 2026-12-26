const test=require('node:test');
const assert=require('node:assert/strict');
for (const lib of ['./engine','./catalog','./combinations']) require(lib+'.js');
const {tracker}=require('./opening.js');
const {combine,book}=require('./round.js');
const catalog=require('../catalog.json'),config=require('./rich-data.json');
const ctx={catalog,config,universal:true};
const cell=(row,col,kind=null,rarity=null,w=1,h=1)=>({row,col,w,h,kind,rarity});
const exact=(i,row,col)=>({...cell(row,col,i.type,i.rarity,i.width,i.height),item_id:i.id});
const run=(s,cs=[])=>combine(s.current(),cs,ctx);
const open={quality:'',category:'',shape:''};
const near=(a,b)=>assert.ok(Math.abs(a-b)<.00001,a+' vs '+b);

test('六品类和全品质，按实际图标标价，重复画面金额不变',()=>{
  const s=tracker(ctx);
  const chosen=[0,1,2,3,4,5].map(type=>catalog.find(i=>i.type===type && i.width===1 && i.height===1));
  const board={items:chosen.map((i,col)=>exact(i,0,col))};
  assert.ok(s.ingest(board,true));
  assert.equal(s.ingest(board,true),false);
  assert.equal(s.current().count,6);
  assert.equal(s.current().tiles,6);
  assert.equal(run(s).amount,chosen.reduce((n,i)=>n+i.price,0));
  for (const i of catalog) {
    s.reset();s.ingest({items:[exact(i,0,0)]});
    assert.equal(run(s).amount,i.price);
  }
});

test('虚线不计价，揭示后合并，不用遮挡帧覆盖早先的物品',()=>{
  const s=tracker(ctx);
  const hint={...cell(1,1,null,2),w:null,h:null,partial:true};
  s.ingest({items:[hint]});
  assert.equal(run(s).hasValue,false);
  s.ingest({items:[cell(0,0,1,null,2,2),cell(0,11,4)]},true);
  const m=s.current();
  assert.equal(m.hints.length,0);assert.equal(m.count,2);
  assert.equal(m.tiles,5);assert.equal(m.raw[0].rarity,2);
  s.ingest({items:[cell(0,0,null,null,2,2),cell(0,10,5)],covered:true},true);
  assert.equal(s.current().visible,m.visible);
  assert.equal(s.current().raw[0].kind,1);
  assert.equal(s.current().complete,false);
});

test('冲突帧整批回退，清空同局轨迹、忽略和手动更正',()=>{
  const s=tracker(ctx),i=catalog.find(i=>i.id==='S_003');
  const q={items:[cell(0,0,1)]};
  s.ingest(q,true);s.pin(q.items[0],i.id);s.ingest(q,true);
  assert.equal(run(s).amount,i.price);
  s.ingest({items:[cell(0,2,2),cell(0,0,4,null,2,2)]},true);
  assert.match(run(s).warning,/轮廓重叠/);
  assert.equal(s.current().count,1);
  s.remove(q.items[0]);s.ingest(q,true);assert.equal(s.current().count,0);
  s.reset();s.ingest(q,true);assert.equal(s.current().count,1);
  assert.equal(s.current().raw[0].manual,false);
  assert.ok(!run(s).warning);
});

test('金、珠宝和音像均可直接扣重，额外的收藏不会被武断排除',()=>{
  const s=tracker(ctx);
  for(const category of [0,1,2,3,4,5]){
    const i=catalog.find(i=>i.type===category && i.rarity===1);
    s.reset();s.ingest({items:[exact(i,0,0)]});
    const clue={...open,category:String(category)};
    assert.equal(run(s,[{...clue,count:1}]).net,0);
    near(run(s,[{...clue,total:i.price}]).amount,i.price);
    assert.ok(run(s,[{...clue,count:2}]).net>0);
    assert.ok(run(s,[{...clue,total:i.price-50}]).warning);
    assert.equal(run(s,[{...clue,count:1},{...open,quality:'1',count:1}]).net,0);
  }
});

test('已知品质为零时重算轮廓条件期望，移除线索可恢复',()=>{
  const s=tracker(ctx);s.ingest({items:[cell(1,0,1,null,2,2)]});
  const initial=run(s).amount;
  const a=run(s,[{...open,quality:'0',count:0}]);
  const rest=catalog.filter(i=>i.type===1 && i.width===2 && i.height===2 && i.rarity!==0);
  near(a.amount,CatalogTabs.modelDistribution(rest,config).mean);
  near(run(s).amount,initial);
});

test('同一组的均价、件数和总价合并，含交叉线索按包含关系校验',()=>{
  const s=tracker(ctx),b=book(),c={...open,category:'0'};
  const frame={candidates:[{...c,mode:'full',unit:'coin',value:'50500'}],
    facts:[{...c,kind:'count',value:3}],latestIndex:0};
  b.ingest(frame,true);b.ingest(frame,true);
  assert.equal(b.groups.size,1);
  near(run(s,[...b.groups.values()]).amount,151500);
  const all={...open,total:4500000};
  const gold={...open,quality:'1',total:2000000};
  near(run(s,[gold,all]).amount,4500000);
  near(run(s,[all,gold]).amount,4500000);
  assert.ok(run(s,[gold,{...all,total:1000000}]).warning);
});

test('六类小计只含已知品类，同形重复物品逐件计，一件同位置只计一次',()=>{
  const s=tracker(ctx);
  const goods=[1,0,3,3,4,2,5].map(type=>catalog.find(i=>i.width===1 && i.height===1 && i.type===type));
  const items=goods.map((g,j)=>exact(g,0,j));
  s.ingest({items:[...items,...items,cell(1,0),{...cell(1,1,3),partial:true}]});
  const {focus,amount}=run(s);
  assert.deepEqual(focus.parts.map(p=>p.type),[1,0,3,2,4,5]);
  assert.deepEqual(focus.parts.map(p=>p.seen),[1,1,2,1,1,1]);
  assert.deepEqual(focus.parts.map(p=>p.count),[1,1,2,1,1,1]);
  assert.equal(focus.count,7);
  assert.deepEqual(focus.parts.map(p=>p.amount),[goods[0].price,goods[1].price,2*goods[2].price,
    goods[5].price,goods[4].price,goods[6].price]);
  assert.equal(focus.amount,goods.reduce((a,g)=>a+g.price,0));
  assert.equal(focus.estimated,false);
  assert.ok(amount>focus.amount);
  s.remove(items[1]);
  assert.equal(run(s).focus.parts[1].amount,null);
  s.reset();
  assert.equal(run(s).focus.amount,null);
});

test('工业总价覆盖已见货；全箱线索已覆盖这一行时仍正确展示品类金额',()=>{
  const s=tracker(ctx);
  const industry={...open,category:'3',total:855000};
  const all={...open,total:6500000};
  const item=catalog.find(i=>i.type===3 && i.price<855000);
  s.ingest({items:[exact(item,0,0)]});
  const a=run(s,[industry]);
  assert.equal(a.focus.parts[2].amount,855000);
  assert.equal(a.focus.estimated,false);
  near(a.amount,855000);
  near(a.net,855000-item.price);
  for (const clues of [[all,industry],[industry,all]]) {
    const r=run(s,clues);
    near(r.amount,all.total);
    assert.equal(r.focus.amount,855000);
  }
  assert.equal(run(s).focus.amount,item.price);
});

test('无品类的线索不摊派，明确零件与未知分开，音像均价按选定数量更新',()=>{
  const s=tracker(ctx);
  const gold={...open,quality:'1',count:10};
  const zero={...open,category:'1',count:0};
  assert.equal(run(s,[gold]).focus.amount,null);
  const empty=run(s,[gold,zero]);
  assert.deepEqual(empty.focus.parts.map(e=>e.amount),[0,null,null,null,null,null]);
  assert.deepEqual(empty.focus.parts.map(e=>e.count),[0,null,null,null,null,null]);
  assert.equal(empty.focus.count,0);
  const audio={...open,category:'0'};
  audio.mean={...audio,value:'50500',mode:'full',unit:'coin'};
  const r=run(s,[audio,gold]);
  assert.equal(r.focus.amount,151500);
  assert.equal(r.focus.count,3);
  assert.equal(r.focus.approxCount,true);
  assert.equal(r.focus.estimated,true);
  const next=r.rows[0].rows[1];
  const picked=run(s,[gold,{...audio,pick:next.count}]).focus;
  assert.equal(picked.amount,next.total);
  assert.equal(picked.count,next.count);
  assert.equal(run(s,[{...open,category:'0',count:3,mean:audio.mean}]).focus.estimated,false);
});

test('六类拆分复用已见扣重与候选修正，发生冲突时不显示旧值',()=>{
  const s=tracker(ctx);
  const loc=cell(0,0,1,null,2,2);
  s.ingest({items:[loc]});
  const noRed={...open,quality:'0',count:0};
  const a=run(s,[noRed]);
  near(a.focus.amount,a.amount);
  assert.equal(a.focus.estimated,true);
  const actual=catalog.find(i=>i.type===0 && i.width===2 && i.height===2);
  assert.ok(s.pin(loc,actual.id));
  const b=run(s);
  assert.equal(b.focus.parts[0].amount,null);
  assert.equal(b.focus.parts[1].amount,actual.price);
  assert.equal(b.focus.parts[1].tiles,4);
  const bad=run(s,[{...open,category:'0',count:0}]);
  assert.ok(bad.warning);
  assert.equal(bad.focus,undefined);
});

test('金色十二格归入收藏，未定品类的金色六格只进已知合计',()=>{
  const s=tracker(ctx);
  const items=[cell(2,0,null,1,4,3),cell(6,7,null,1,2,3)];
  s.ingest({items},true);
  const a=run(s);
  assert.deepEqual(a.focus.parts.map(p=>p.seen),[1,0,0,0,0,0]);
  assert.equal(a.focus.parts[0].inferred,1);
  assert.equal(a.focus.count,1);
  assert.equal(a.focus.parts[0].tiles,12);
  assert.ok(a.amount>a.focus.amount);
  s.ingest({items:[{...items[0],kind:1},{...items[1],kind:3}]},true);
  const b=run(s);
  assert.equal(b.focus.parts[0].inferred,0);
  assert.equal(b.focus.parts[2].seen,1);
  assert.equal(b.focus.count,2);
  near(b.amount,b.focus.amount);
});

test('六类已见物品与六条品类总价分别扣重，清空后各类均为未知',()=>{
  const s=tracker(ctx);
  const goods=[1,0,3,2,4,5].map(type=>catalog.find(i=>i.width===1 && i.height===1 && i.type===type));
  const board={items:goods.map((g,j)=>exact(g,0,j))};
  const totals=goods.map(g=>({...open,category:String(g.type),total:g.price*2}));
  s.ingest(board,true);
  for (const order of [totals,[...totals].reverse()]) {
    s.ingest(board,true);
    const r=run(s,order);
    assert.deepEqual(r.focus.parts.map(p=>p.amount),totals.map(t=>t.total));
    assert.equal(r.focus.estimated,false);
    near(r.focus.amount,r.amount);
    near(r.net,r.base);
  }
  s.reset();
  assert.deepEqual(run(s).focus.parts.map(p=>p.amount),Array(6).fill(null));
});

test('品类总件数覆盖已见件数，跨类线索、重复扫描、清空不串数',()=>{
  const s=tracker(ctx);
  const board={items:[cell(0,0,0),cell(0,1,0),cell(1,0,3),cell(1,1)]};
  const audio={...open,category:'0',count:5};
  const all={...open,count:20};
  for(let k=0;k<2;k++){
    s.ingest(board,true);
    const f=run(s,[audio,all]).focus;
    assert.deepEqual(f.parts.map(p=>p.count),[null,5,1,null,null,null]);
    assert.equal(f.parts[1].seen,2);
    assert.equal(f.count,6);
    assert.equal(f.approxCount,false);
    assert.equal(f.minCount,false);
  }
  assert.equal(run(s).focus.count,3);
  s.reset();
  assert.equal(run(s).focus.count,null);
  assert.equal(run(s,[audio]).focus.count,5);
});

test('价格已知而数量未知时不编造件数，至少件数与约数分开',()=>{
  const s=tracker(ctx);
  const price={...open,category:'3',total:855000};
  const count={...open,category:'4',count:2};
  const f=run(s,[price,count]).focus;
  assert.equal(f.parts[2].count,null);
  assert.equal(f.count,2);
  assert.equal(f.minCount,true);
  const item=catalog.find(i=>i.type===3 && i.price<855000);
  s.ingest({items:[exact(item,0,0)]});
  const a=run(s,[price,count]).focus;
  assert.equal(a.count,3);
  assert.equal(a.parts[2].minCount,true);
  assert.equal(a.parts[2].amount,855000);
  const t=run(s,[{...open,category:'3',tiles:18}]).focus;
  assert.equal(t.approxCount,true);
  assert.ok(t.count>=1);
});
