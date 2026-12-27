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

const dash=(row,col,kind,rarity)=>({...cell(row,col,kind,rarity),w:null,h:null,partial:true});
const sixGold={...open,quality:'1',count:6};
const equipmentTotal={...open,category:'2',total:1570000};
function goldBoard() {
  const s=tracker(ctx);
  const items=[cell(0,1,1,1,4,3),cell(1,7,4,1),cell(2,7,1,1,1,2),cell(3,6,1,1),
    cell(0,5,2,0,2,3),dash(0,0,2,1),dash(4,6,2,1)];
  s.ingest({items},true);
  return {s,items};
}

test('4 件实线金和战术总价内 2 件虚线金已齐，重复识别和顺序不影响净增',()=>{
  const {s,items}=goldBoard();
  const value=s.current().lots.filter(g=>g.rarity===1).reduce((v,g)=>v+g.mean*g.places.length,0);
  for (const order of [[sixGold,equipmentTotal],[equipmentTotal,sixGold]]) {
    s.ingest({items:[...items,...items],covered:true},true);
    assert.equal(s.current().hints.length,2);
    const r=run(s,order);
    assert.ok(!r.warning);
    const gold=r.rows.find(t=>t.c.quality==='1');
    assert.equal(gold.delta,0);
    assert.match(gold.explanation,/实线 4 件.*虚线 2 件.*6 件，已齐.*战术装备总价/);
    const part=r.focus.parts.find(p=>p.type===2);
    assert.deepEqual([part.count,part.minCount,part.amount],[3,true,1570000]);
    near(r.amount,value+1570000);
    near(r.amount,run(s,[equipmentTotal]).amount);
    near(r.amount,r.focus.amount);
    near(r.net,r.rows.reduce((n,t)=>n+t.delta,0));
  }
  assert.match(run(s,[{...sixGold,count:5},equipmentTotal]).warning,/已见 6 件/);
  const seven=run(s,[{...sixGold,count:7},equipmentTotal]);
  const pool=catalog.filter(i=>i.rarity===1 && i.type!==2);
  near(seven.rows[0].delta,CatalogTabs.modelDistribution(pool,config).mean);
});

test('虚线转为实线时只移动一次金额，补上同类总价后替换原估价',()=>{
  const {s,items}=goldBoard();
  const clues=[sixGold,equipmentTotal];
  const start=run(s,clues).amount;
  const avg=CatalogTabs.modelDistribution(catalog.filter(i=>i.rarity===1 && i.type===2),config).mean;
  near(run(s,[sixGold]).net,avg*2);
  for (const [j,mark] of items.slice(-2).entries()) {
    s.ingest({items:[cell(mark.row,mark.col,2,1)]},true);
    s.ingest({items:[mark]},true);
    assert.equal(s.current().hints.length,1-j);
    near(run(s,[sixGold]).net,avg*(1-j));
    const r=run(s,clues);
    assert.equal(r.rows[0].delta,0);
    near(r.amount,start);
    assert.equal(r.focus.parts.find(p=>p.type===2).count,3);
  }
  s.reset();
  assert.equal(s.current().hints.length,0);
  assert.ok(run(s,[sixGold]).net>0);
});

test('已齐后其他轮廓排除金色，候选调整归入已见估价，移除件数恢复',()=>{
  const {s}=goldBoard();
  s.ingest({items:[cell(6,0,1,null,2,2)]},true);
  const orig=run(s,[equipmentTotal]);
  const r=run(s,[sixGold,equipmentTotal]);
  const lot=r.board.lots.find(g=>g.w===2 && g.h===2);
  assert.ok(lot.goods.length && lot.goods.every(i=>i.rarity!==1));
  near(lot.goods.reduce((a,i)=>a+i.p,0),1);
  assert.equal(r.rows[0].delta,0);
  assert.ok(r.base<orig.base);
  near(r.net,orig.net);
  near(r.base+r.net,r.amount);
  near(run(s,[equipmentTotal]).base,orig.base);
});

test('有价线索只覆盖交集，未知品质、无关品类和未知形状都不凭空扣件',()=>{
  const s=tracker(ctx);
  const marks=[dash(0,0,2,null),dash(4,6,0,1),dash(8,8,null,1)];
  s.ingest({items:marks},true);
  assert.equal(run(s).hasValue,false);
  const a=run(s,[equipmentTotal,{...sixGold,count:2}]);
  assert.ok(!a.warning && a.rows[1].delta>0);
  assert.doesNotMatch(a.rows[1].explanation,/已齐/);
  assert.ok(run(s,[{...sixGold,shape:'2x2',count:1}]).net>0);
  const b=run(s,[{...open,category:'0',total:400000},{...sixGold,count:2}]);
  assert.ok(!b.warning && b.rows[1].delta>0);
  assert.match(b.rows[1].explanation,/虚线 1 件.*音像文件总价/);
});

test('其他品质也按已计件数扣重，虚线单独出现不计价，品类均价不遗漏已知虚线',()=>{
  const s=tracker(ctx);
  s.ingest({items:[dash(3,7,0,2)]});
  const audio={...open,category:'0'};
  const p={...open,quality:'2',count:1};
  const r=run(s,[p,{...audio,total:450000}]);
  near(r.amount,450000);
  assert.equal(r.rows[0].delta,0);
  assert.equal(r.focus.parts[1].count,1);
  const average={...audio,mean:{...audio,unit:'coin',mode:'full',value:'50500'}};
  assert.equal(run(s,[average,p]).rows[1].delta,0);
  s.ingest({items:[dash(5,0,0,2),dash(5,5,0,2),dash(9,7,0,2)]});
  assert.ok(run(s,[average]).rows[0].n>=4);
});

test('整类已看全后，金 49 格、紫 8 件都不能重复补价，真实总价仍可修正',()=>{
  // Both item prices and silhouettes were visible before the settlement.
  const s=tracker(ctx);
  const items=[
    cell(0,0,3,4),cell(0,1,4,1,2,2),cell(0,4,null,4,3,3),cell(0,7,0,3,2,2),
    cell(0,9,4,3,1,2),cell(0,10,2,1,1,2),cell(0,11,0,3,1,2),cell(2,1,0,1,2,3),
    cell(2,7,2,4,2,1),cell(2,9,1,null,3,4),cell(3,3,3,2,2,3),cell(3,5,3,4),
    cell(3,6,3,2,3,2),cell(5,1,4,4,2,2),cell(5,6,1,1),cell(5,7,2,null,2,2),
    cell(6,0,1,null,1,2),cell(6,3,5,1,1,2),cell(6,4,3,3,2,1),cell(6,6,4,2,1,2),
    cell(6,9,2,null,1,2),cell(6,10,1,null,2,2),cell(7,4,0,1,2,2),cell(7,7,2,1,2,2),
    cell(8,0,3,2),cell(8,3,0,1),cell(8,6,4,2),cell(8,9,2,0,2,1),
    dash(0,3,5,null),dash(2,3,5,null),
  ];
  for (const [index,id] of [[3,'B_031'],[6,'B_047'],[7,'S_008'],[22,'S_001'],[27,'Z_045']])
    items[index].item_id=id;
  s.ingest({items},true);
  const mean=(category,value)=>({...open,category,mean:{...open,category,mode:'full',unit:'coin',value,precision:2}});
  const measured=[mean('5','55338.89'),mean('2','144083.33')];
  const gold={...open,quality:'1',tiles:49}, purple={...open,quality:'2',count:8};
  const clues=[gold,purple,...measured];
  const calc=(revealed,cs=clues)=>combine(s.current(),cs,{...ctx,revealed});
  const base=calc([],measured);
  const before=calc([]);
  assert.ok(!before.warning && before.rows[0].delta>0);
  near(calc([2]).amount,before.amount);
  near(calc([0,2,3,4]).amount,calc([0,3,4]).amount);
  const partial=calc([0,1]);
  assert.match(partial.rows[0].explanation,/仅补估工业、珠宝/);
  assert.ok(partial.rows[0].delta>0 && partial.rows[0].delta<before.rows[0].delta);
  const all=[0,1,2,3,4];
  for (const cs of [clues,[...clues].reverse()]) {
    const r=calc(all,cs);
    assert.ok(!r.warning);
    for (const row of r.rows.filter(r=>r.c.quality)) {
      assert.equal(row.delta,0);
      assert.match(row.explanation,/音像、收藏、工业、珠宝已按轮廓计价.*战术、日用已有线索估值/);
    }
    near(r.amount,base.amount);
    near(r.amount,r.focus.amount);
    assert.equal(r.focus.count,35);
    near(r.focus.parts.find(p=>p.type===5).amount,498050);
    near(r.focus.parts.find(p=>p.type===2).amount,864500);
  }
  const actual=calc(all,[{...open,category:'3',total:163200},...clues]);
  near(actual.focus.parts.find(p=>p.type===3).amount,163200);
  assert.ok(actual.amount<base.amount);
  near(calc([]).amount,before.amount);
});

test('只排除有完整棋盘证据的品类，遮挡、虚线和未读到的品类不会误扣',()=>{
  const s=tracker(ctx);
  const gold={...open,quality:'1',count:5};
  const r=()=>combine(s.current(),[gold],{...ctx,revealed:[0,1,2,3,4,5]});
  const items=[cell(0,0,0,1,2,3),cell(1,4,1,1),dash(4,1,1,1)];
  s.ingest({items,covered:true},true);
  assert.equal(r().shown.size,0);
  s.ingest({items,covered:false},true);
  assert.deepEqual([...r().shown],[0]);
  assert.ok(r().rows[0].delta>0);
  s.ingest({items,covered:true},true);
  assert.deepEqual([...r().shown],[0]);
  s.reset();
  s.ingest({items,covered:true},true);
  assert.equal(r().shown.size,0);
});

test('整类识别去重、手动修正和换局清空',()=>{
  const b=book();
  assert.ok(b.ingest({revealed:['0',null,'','6'],board:{revealed:['1']}},true).changed);
  assert.deepEqual(b.revealed,[0,1]);
  assert.equal(b.ingest({revealed:['0','1']},true).changed,false);
  b.setRevealed(0,false);
  b.setRevealed(3,true);
  b.ingest({revealed:['0','4']},true);
  assert.deepEqual(b.revealed,[1,3,4]);
  b.clear();
  assert.deepEqual(b.revealed,[]);
  assert.ok(!b.manual(0));
  b.ingest({revealed:['0']},true);
  assert.deepEqual(b.revealed,[0]);
});

const wave=(row,kind)=>[cell(row,0,kind,1),cell(row,2,kind,2),cell(row,4,kind,1)];
const scan=(b,round,items,beforePurchase=true,extra={})=>
  b.ingest({board:{round,items,beforePurchase,...extra}},true);

test('连续换回合记住整批轮廓，记录可确认推断，整局重置',()=>{
  const b=book(), one=wave(0,2), two=one.concat(wave(1,4)), three=two.concat(wave(2,0));
  scan(b,1,one,false);
  assert.deepEqual(b.revealed,[]);
  scan(b,2,two);
  assert.deepEqual(b.revealed,[2,4]);
  assert.equal(b.revealSource(4),'第 2 回合推断');
  assert.ok(b.ingest({revealed:['2','4'],identified:['5']},true).changed);
  assert.equal(b.revealSource(2),'线索记录');
  scan(b,3,three);
  assert.ok(b.inferred(0));
  assert.equal(b.revealSource(0),'第 3 回合推断');
  assert.equal(scan(b,3,three).changed,false);
  b.ingest({candidates:[]},true);
  scan(b,3,three,false,{revealed:['3']});
  assert.deepEqual(b.revealed,[0,2,3,4]);
  assert.deepEqual(b.identified,[5]);
  b.setLabels(5,false);
  b.ingest({identified:['5']},true);
  assert.deepEqual(b.identified,[]);
  assert.ok(b.hasLabels(5));
  b.setLabels(5,true);
  assert.deepEqual(b.identified,[5]);
  assert.equal(b.revealSource(3),'已购线索');
  b.setRevealed(0,false);
  b.ingest({revealed:['0']},true);
  assert.ok(!b.revealed.includes(0));
  b.setRevealed(0,true);
  assert.equal(b.revealSource(0),'手动');
  b.clear();
  assert.deepEqual(b.revealed,[]);
  assert.deepEqual(b.identified,[]);
  scan(b,3,three);
  assert.deepEqual(b.revealed,[]);
});

test('遮挡、孤帧、零散抽取、同品质或购买后的变化不能当成整类揭示',()=>{
  const one=wave(0,4), next=wave(2,0);
  for (const [batch,before,extra,n=2] of [
    [next,false,{}],[next,true,{covered:true}],[next,true,{},3],[next.slice(0,2),true,{}],
    [next.concat(cell(3,0,1,1)),true,{}],[next.concat(dash(3,0,0,1)),true,{}],
    [next.map(i=>({...i,rarity:1})),true,{}],[next.map(i=>({...i,kind:null})),true,{}]
  ]) {
    const b=book();
    scan(b,1,one);
    scan(b,n,one.concat(batch),before,extra);
    assert.deepEqual(b.revealed,[]);
  }
  const b=book();
  scan(b,1,one);
  scan(b,2,one.concat(next));
  assert.deepEqual(b.revealed,[0,4]);
  const later=one.concat(next,cell(4,2,0,1));
  scan(b,2,later,false);
  assert.deepEqual(b.revealed,[4]);
  scan(b,3,later.concat(wave(3,2)));
  assert.ok(!b.revealed.includes(0));
  b.ingest({revealed:['0']},true);
  scan(b,undefined,later.concat(cell(5,2,0,1)),false);
  assert.equal(b.revealSource(0),'线索记录');
});

test('轮廓先排除看全或已标品类，再按原权重计算期望，取消后可还原',()=>{
  const s=tracker(ctx), typed=cell(2,6,0,1,2,2), blind=cell(0,0,null,1,2,2);
  s.ingest({items:[blind,typed,dash(6,7,5,1),cell(0,3,null,1,2,2)]});
  const m=s.current(), base=run(s);
  const calc=(revealed,identified=[])=>combine(m,[],{...ctx,revealed,identified});
  const check=(r,omitted)=>{
    assert.ok(!r.warning);
    const lot=r.board.lots.find(g=>g.kind==null);
    const items=catalog.filter(i=>i.rarity===1 && i.width===2 && i.height===2 && !omitted.includes(i.type));
    const sum=items.reduce((v,i)=>v+config.weights[i.id],0);
    assert.equal(lot.goods.length,items.length);
    for (const item of lot.goods) {
      assert.ok(!omitted.includes(item.type));
      near(item.p,config.weights[item.id]/sum);
    }
    near(lot.mean,items.reduce((v,i)=>v+config.weights[i.id]*i.price,0)/sum);
    const audio=m.lots.find(g=>g.kind===0);
    near(r.base,audio.mean+lot.mean*2);
    near(r.amount,r.base);
    near(r.focus.parts.find(p=>p.type===0).amount,audio.mean);
    assert.equal(r.board.count,3);
  };
  check(calc([0]),[0]);
  const filtered=calc([0],[5]);
  check(filtered,[0,5]);
  assert.deepEqual([...filtered.shown],[0]);
  assert.deepEqual([...filtered.identified],[5]);
  near(calc([]).amount,base.amount);
  assert.equal(m.lots.find(g=>g.kind==null).reasons,undefined);
  s.ingest({items:[{...blind,kind:0}]});
  const revealed=combine(s.current(),[],{...ctx,revealed:[0],identified:[5]});
  assert.equal(revealed.focus.parts.find(p=>p.type===0).count,2);
  assert.equal(revealed.board.count,3);
});

test('用排除法推到单一品类后计入本类小计，保留唯一形状，冲突可撤销',()=>{
  const s=tracker(ctx);
  const fixed=[0,2,4,5].map((t,k)=>cell(0,k,t,1));
  s.ingest({items:[...fixed,cell(1,0,null,1,2,2),cell(4,0,null,1,4,3)]});
  const m=s.current();
  const r=combine(m,[],{...ctx,revealed:[0,2,4,5]});
  assert.ok(!r.warning);
  assert.equal(r.focus.parts.find(p=>p.type===1).count,2);
  assert.ok(r.board.lots.find(g=>g.w===2).goods.every(i=>i.type===1));
  const unique=r.board.lots.find(g=>g.w===4);
  assert.ok(unique.goods.every(i=>i.type===1));
  near(r.focus.amount,r.amount);
  const conflict=combine(m,[],{...ctx,revealed:[0,1,2,4,5]});
  assert.match(conflict.warning,/候选品类都被排除/);
  assert.ok(conflict.focus);
  const restored=combine(m,[],{...ctx,revealed:[0,2,4,5]});
  near(restored.amount,r.amount);
  assert.equal(restored.board.lots.find(g=>g.w===4).mean,unique.mean);
});

test('轮廓候选同时受数量、总占格和整类标记限制，已标品类的虚线仍可由线索计价',()=>{
  const s=tracker(ctx);
  s.ingest({items:[cell(0,0,0,1,2,2),cell(0,4,null,1,2,2),dash(5,3,5,1)]});
  const m=s.current();
  const a={...open,category:'1',count:0}, b={...open,category:'2',tiles:0};
  for (const clues of [[a,b],[b,a]]) {
    const r=combine(m,clues,{...ctx,revealed:[0],identified:[5]});
    assert.ok(!r.warning);
    const lot=r.board.lots.find(g=>g.kind==null);
    assert.ok(lot.goods.every(i=>i.type===4));
    near(lot.goods.reduce((v,i)=>v+i.p,0),1);
    assert.equal(r.focus.parts.find(p=>p.type===4).count,1);
  }
  const r=combine(m,[{...open,quality:'1',tiles:10}],{...ctx,revealed:[0],identified:[5]});
  assert.ok(r.net>0 && !r.shown.has(5));
  assert.match(r.rows[0].explanation,/虚线 1 件/);
  assert.doesNotMatch(r.rows[0].explanation,/约 [\d.]+ 件 ×/);
});

test('右边界和下方音像卡住一格红，按已齐日用排除后估算珠宝，原始识别可恢复',()=>{
  const s=tracker(ctx),h=dash(3,11,null,0),audio=cell(4,11,0,1,1,2);
  const calc=(revealed=[0,5],clues=[])=>combine(s.current(),clues,{...ctx,revealed});
  s.ingest({items:[cell(0,0,5,1),h,dash(0,11,null,1)]},true);
  assert.equal(calc().board.count,1);
  s.ingest({items:[audio]},true);
  const plain=calc([]),r=calc(),red=r.board.lots.find(g=>g.geometry);
  assert.deepEqual([r.board.count,r.board.tiles,r.board.hints.length,r.board.inferredCount],[3,4,1,1]);
  assert.deepEqual(r.board.hints[0].sizes.sort(),['1×1','1×2']);
  assert.deepEqual([red.row,red.col,red.w,red.h],[3,11,1,1]);
  assert.match(red.geometry,/右侧到边界.*下方被音像文件挡住/);
  assert.deepEqual(red.goods.map(i=>i.id),['Z_016','Z_036']);
  assert.deepEqual(plain.board.lots.find(g=>g.geometry).goods.map(i=>i.type).sort(),[4,4,5,5]);
  assert.equal(plain.focus.parts.find(p=>p.type===4).count,null);
  const jewels=r.focus.parts.find(p=>p.type===4);
  assert.deepEqual([jewels.count,jewels.tiles,jewels.inferred],[1,1,1]);
  near(jewels.amount,(1500000*13+1100000*11)/24);
  near(r.amount,s.current().visible+jewels.amount);
  assert.equal(s.current().hints.length,2);
  assert.equal(s.current().raw.length,2);
  s.ingest({items:[h,audio,h],covered:false},true);
  near(calc().amount,r.amount);
  s.remove(audio);
  assert.equal(calc().board.hints.length,2);
  assert.equal(calc().board.inferredCount,0);
  s.reset();
  assert.equal(calc().hasValue,false);
});

test('红色推断和件数、占格、总价相交只算一次，实物揭晓后替代推断',()=>{
  const s=tracker(ctx),mark=dash(9,11,null,0),actual=catalog.find(i=>i.id==='Z_016');
  s.ingest({items:[cell(0,0,5,1),mark]});
  const grade={...open,quality:'0',count:1,tiles:1};
  const total={...open,category:'4',total:actual.price};
  for (const cs of [[grade,total],[total,grade]]) {
    const r=combine(s.current(),cs,{...ctx,revealed:[5]});
    assert.ok(!r.warning);
    assert.equal(r.rows.find(t=>t.c===grade).delta,0);
    near(r.amount,s.current().visible+actual.price);
    assert.equal(r.focus.parts.find(p=>p.type===4).count,1);
  }
  s.ingest({items:[exact(actual,9,11)]},true);
  s.ingest({items:[mark]},true);
  const r=run(s,[grade,total]);
  assert.deepEqual([r.board.count,r.board.tiles,r.board.hints.length,r.net],[2,2,0,0]);
  assert.equal(r.board.lots.some(g=>g.geometry),false);
  near(r.amount,s.current().visible);
});

test('相邻虚线互相限制，金工业只能横放两格，上方金只剩一格',()=>{
  const a=dash(8,11,null,1),b=dash(9,10,3,1);
  for (const items of [[a,b],[b,a]]) {
    const s=tracker(ctx);
    s.ingest({items});
    const r=run(s,[{...open,quality:'1',count:2,tiles:3}]);
    assert.ok(!r.warning);
    assert.deepEqual(r.board.raw.map(i=>[i.row,i.col,i.w,i.h]),[[8,11,1,1],[9,10,2,1]]);
    assert.equal(r.board.hints.length,0);
    assert.equal(r.board.tiles,3);
    assert.equal(r.net,0);
    const part=r.focus.parts.find(p=>p.type===3);
    assert.equal(part.count,1);
    near(part.amount,global.CatalogTabs.modelDistribution(catalog.filter(i=>
      i.type===3 && i.rarity===1 && i.width===2 && i.height===1),config).mean);
    assert.equal(combine({...s.current(),skipInference:true},[],ctx).hasValue,false);
    assert.equal(s.current().hints.length,2);
  }
});

test('实线或虚线卡住右下方才收窄尺寸，左上邻居、记录遮挡和无解位置不补价',()=>{
  const s=tracker(ctx);
  s.ingest({items:[cell(1,0),cell(0,1),dash(1,1,null,1)]});
  assert.equal(run(s).board.inferredCount,0);
  s.ingest({items:[dash(1,2,null,2),dash(2,1,null,3)]});
  const r=run(s);
  assert.equal(r.board.inferredCount,1);
  assert.equal(r.board.hints.length,2);
  assert.equal(r.board.lots.find(g=>g.geometry).goods.every(i=>i.rarity===1 && i.width*i.height===1),true);
  s.reset();
  s.ingest({covered:true,items:[dash(9,9,null,1)]});
  assert.equal(run(s).hasValue,false);
  s.reset();
  s.ingest({items:[dash(9,11,3,1)]}); // 金工业最窄为两列
  assert.equal(run(s).hasValue,false);
  assert.equal(run(s).board.hints.length,1);
});

test('按已知总格数为其他虚线留位置，移除线索恢复多种轮廓',()=>{
  const s=tracker(ctx);
  s.ingest({items:[dash(0,0,null,1),dash(3,3,null,1)]});
  assert.equal(run(s).hasValue,false);
  const r=run(s,[{...open,quality:'1',tiles:2}]);
  assert.deepEqual([r.board.count,r.board.tiles,r.net],[2,2,0]);
  assert.equal(run(s).board.hints.length,2);
  const one=run(s,[{...open,quality:'1',tiles:3}]);
  assert.equal(one.board.count,0);
  assert.ok(one.net>0);
});

test('六金中被卡住的战术金转入棋盘后，战术总价与金色件数不会重复计价',()=>{
  const {s}=goldBoard();
  s.ingest({items:[cell(1,0,4,2,1,2)]},true);
  const clues=[sixGold,equipmentTotal],r=run(s,clues);
  const paused=combine({...s.current(),skipInference:true},clues,ctx);
  assert.equal(r.board.inferredCount,1);
  assert.equal(r.rows.find(t=>t.c===sixGold).delta,0);
  assert.equal(r.focus.parts.find(t=>t.type===2).amount,equipmentTotal.total);
  near(r.amount,paused.amount);
  assert.ok(r.base>paused.base);
  near(r.net-paused.net,paused.base-r.base);
});

// Input is row, column, category, grade, width, height, optional catalogue ID.
// Use the observed rectangles only. No end-of-round prices go into the model.
function testBoard(rects,hints) {
  const s=tracker(ctx);
  const items=rects.map(([r,c,k,q,w,h,item_id])=>({...cell(r,c,k,q,w,h),item_id}));
  s.ingest({items:[...items,...hints]},true);
  return s.current();
}

const observedMean=value=>({mode:'full',value:String(value),unit:'coin'});

test('跨多个轮廓的金色金额按剩余件数和格数扣重，示例必须保留已见两格金',()=>{
  const m=testBoard([
    [0,0,5,2,3,2],[0,6,0,2,2,1],[0,8,0,1,1,2],[0,10,1,1,2,1,'S_026'],
    [1,6,2,null,2,3],[1,10,0,1,2,3],[2,2,1,2,1,2],[2,8,3,1,2,3],
    [3,5,5,2,1,1],[4,2,5,2,1,1],[4,5,5,2,3,2],[4,10,4,2,2,1],
    [5,2,5,2,1,1],[5,8,4,4,1,1],[5,9,5,2,3,2],[6,0,5,2,1,1],
    [6,1,5,2,3,2],[6,4,1,0,2,2,'Z_021'],[6,6,1,1,1,1,'S_111'],[6,7,0,2,1,1],
    [7,0,0,2,1,1],
  ],[dash(0,3,null,2),dash(3,3,null,3),dash(5,0,null,4),dash(6,8,null,3)]);
  const cs=[
    {...open,shape:'a6',mean:observedMean(357394.44)},
    {...open,shape:'1x1',mean:observedMean(25972.22)},
    {...open,quality:'1',tiles:23,mean:observedMean(635666.67)},
    {...open,category:'2',mean:observedMean(153750)},
    {...open,quality:'2',tiles:53},{...open,quality:'3',tiles:7},
    {...open,shape:'a2',mean:observedMean(212357.14)}
  ];
  const opts={...ctx,rounding:'nearest',revealed:[0,4,5]};
  const v=combine(m,cs,opts);
  assert.ok(!v.warning);
  const gold=v.rows.find(r=>r.c.quality==='1');
  assert.deepEqual([gold.n,gold.b.count,gold.b.tiles,gold.delta],[6,5,17,0]);
  assert.match(gold.explanation,/余 1 件共 6 格/);
  assert.match(gold.explanation,/相位桩.*140 万/);
  for (const update of [{pick:6},{count:6}]) {
    const chosen=cs.map(c=>c.quality==='1' ? {...c,...update} : c);
    near(v.amount,combine(m,chosen,opts).amount);
  }
  const before=combine(m,cs.filter(c=>c.shape!=='a2'),opts);
  const early=before.rows.find(r=>r.c.quality==='1');
  const seen=m.lots.filter(g=>g.rarity===1 && g.w*g.h===2);
  near(early.delta+seen.reduce((n,g)=>n+g.mean*g.places.length,0),960000);
  const six=v.examples.find(e=>e.shape==='a6').example(9,3216550);
  assert.ok(six.examples[0].goods.some(([i,k])=>i.id==='S_004' && k===1));
  near(v.amount,combine(m,cs.slice().reverse(),opts).amount);
  const partial=combine(m,cs.filter(c=>c.shape!=='a6'),opts);
  assert.ok(partial.rows.find(r=>r.c.quality==='1').delta>0);
  const group=v.examples.find(r=>r.shape==='a2');
  assert.equal(group.seen,5);
  assert.equal(group.example(4,1486500),null);
  const {goods}=group.example(7,1486500).examples[0];
  assert.equal(goods.reduce((n,[,k])=>n+k,0),7);
  assert.equal(goods.reduce((n,[i,k])=>n+i.price*k,0),1486500);
  assert.ok(goods.some(([i])=>i.id==='S_026'));
  assert.ok(goods.every(([i])=>i.rarity!==0));
});

test('一格均价可以下调棋盘，最大件价和剩余金格只约束白框，不额外加价',()=>{
  const m=testBoard([
    [0,0,1,1,4,3],[0,6,3,2,3,3],[0,9,5,3,3,3],[2,4,2,1,1,2],
    [2,5,null,2,1,2],[3,0,5,4,3,3],[3,3,5,1,1,2],[3,6,0,null,2,2],
    [3,8,4,null,2,2],[3,10,5,2,2,1],[4,4,null,2,2,3],[4,10,5,3,1,1],
    [4,11,5,1,1,2],[5,3,5,4,1,2],[5,6,null,2,2,3],[5,8,5,2,1,2],
    [5,10,null,2,1,2],[6,0,null,2,1,2],[6,1,1,1,2,1],[6,11,1,1,1,2],
    [7,1,null,2,2,3],[7,3,3,1,2,3],[7,5,2,null,1,2],[7,10,4,null,1,2],
    [8,0,0,null,1,2],[8,6,1,2,1,2],[8,7,null,2,1,1],[8,11,3,2,1,1],
    [9,7,3,2,1,1],
  ],[dash(9,5,null,1)]);
  const clues=[
    {...open,shape:'a2',mean:observedMean(179371.88)},
    {...open,shape:'1x1',mean:observedMean(58890)},
    {...open,quality:'4',total:3000},{...open,quality:'1',tiles:33},
    {...open,category:'5',mean:observedMean(28562.5)}
  ];
  const opts={...ctx,rounding:'nearest',revealed:[1,3,5],events:[
    {kind:'gradeOutlines',value:'2'},{kind:'highestOutline',value:1,grade:1},
    {kind:'largestPrice',value:480000}
  ]};
  const v=combine(m,clues,opts);
  assert.ok(!v.warning);
  const singles=v.rows.find(r=>r.c.shape==='1x1');
  const prior=v.board.lots.filter(g=>g.w*g.h===1).reduce((n,g)=>n+g.mean*g.places.length,0);
  assert.equal(singles.n,5);
  assert.ok(singles.delta<0);
  near(prior+singles.delta,294450);
  const byShape=(w,h,kind)=>v.board.lots.find(g=>g.w===w && g.h===h && g.kind===kind);
  near(byShape(4,3,1).mean,480000);
  const audio=byShape(2,2,0);
  const p=audio.goods.filter(i=>i.rarity===1).reduce((n,i)=>n+i.p,0);
  assert.ok(p>0 && p<.5);
  assert.ok(audio.goods.every(i=>[1,3].includes(i.rarity)));
  assert.equal(v.rows.find(r=>r.c.quality==='1').delta,0);
  near(v.amount,combine(m,clues.slice().reverse(),opts).amount);
  assert.ok(v.amount<combine(m,clues,{...opts,events:[]}).amount);
  near(v.amount,v.base+v.rows.reduce((n,r)=>n+r.delta,0));
});

test('只在完整棋盘暂定最高品质，后续实物可以推翻，删掉的线索不自动回写',()=>{
  const b=book(), top={kind:'highestOutline',value:1};
  b.ingest({boardEvents:[top,top]},true);
  const board={items:[cell(0,0,5,1)],emptyCells:Array.from({length:119},(_,i)=>i+1)};
  for (const sample of [{...board,covered:true},{items:board.items},{...board,items:[cell(0,0,5)]}]) {
    b.ingest({board:sample},true);
    assert.deepEqual(b.events,[top]);
  }
  b.ingest({board},true);
  assert.equal(b.events[0].grade,1);
  b.ingest({board:{items:[cell(0,0,5,1),dash(0,1,null,0)]}},true);
  assert.equal(b.events[0].grade,undefined);
  b.removeEvent(top);
  b.ingest({boardEvents:[top]},true);
  assert.deepEqual(b.events,[]);
  b.clear();
  b.ingest({boardEvents:[top]},true);
  assert.deepEqual(b.events,[top]);
});

test('虚线只在完整棋盘确认该格为空后撤销，手动忽略不屏蔽同位置的实物',()=>{
  const s=tracker(ctx), base=cell(3,0,0,3,2,2), red=dash(0,4,null,0);
  const initial={items:[base,red]};
  s.ingest(initial,true);
  for (const board of [{items:[base]}, {items:[base],covered:true,emptyCells:[4]},
                       {items:[cell(2,1,5,2)],emptyCells:[4]}]) {
    s.ingest(board,true);
    assert.equal(s.current().hints.length,1);
  }
  s.ingest({items:[base,cell(2,1,5,2)],emptyCells:[4]},true);
  assert.equal(s.current().hints.length,0);
  s.ingest(initial,true);
  s.remove(red);
  s.ingest(initial,true);
  assert.equal(s.current().hints.length,0);
  s.ingest({items:[base,cell(0,4,4,0)]},true);
  assert.ok(s.current().raw.some(i=>i.col===4 && i.rarity===0));
});

test('右边界红衣锁定一格，横两格战术认出实物后替换估价，已齐占格不随重扫增加',()=>{
  const s=tracker(ctx), shirt=dash(4,11,5,0), below=cell(5,9,2,null,3,2), weapon=cell(7,4,2,0,2,1);
  const calc=()=>combine(s.current(),[],{...ctx,revealed:[2,5]});
  const clothing=r=>r.board.lots.find(g=>g.kind===5);
  const tiles=r=>r.focus.parts.filter(p=>r.shown.has(p.type)).map(p=>[p.type,p.seen,p.tiles]);
  s.ingest({items:[shirt]},true);
  assert.deepEqual([clothing(calc()).w,clothing(calc()).h],[1,1]);
  s.ingest({items:[shirt,below,weapon]},true);
  const estimated=calc(), one=clothing(estimated);
  assert.match(one.geometry,/右侧到边界.*下方被战术装备挡住.*1×1/);
  assert.deepEqual(one.goods.map(i=>i.id).sort(),['Z_032','Z_044']);
  near(one.mean,976000);
  assert.deepEqual(tiles(estimated),[[2,2,8]]);
  const found={...weapon,item_id:'Z_026'};
  s.ingest({items:[found,found]},true);
  s.ingest({items:[weapon,shirt],covered:true},true);
  const r=calc(), red=r.board.lots.find(g=>g.rarity===0 && g.kind===2);
  assert.deepEqual(red.goods.map(i=>i.id),['Z_026']);
  near(red.mean,1200000);
  near(r.amount-estimated.amount,1200000-estimated.board.lots.find(g=>g.kind===2 && g.rarity===0).mean);
  assert.deepEqual([r.board.count,r.board.tiles],[3,9]);
  const solid=cell(4,11,5,0);
  s.ingest({items:[solid,below,found]},true);
  assert.deepEqual(tiles(calc()),[[2,2,8],[5,1,1]]);
  assert.ok(!clothing(calc()).geometry);
  near(calc().amount,r.amount);
  s.ingest({items:[{...solid,item_id:'Z_044'}]},true);
  near(clothing(calc()).mean,850000);
  assert.deepEqual(tiles(calc()),[[2,2,8],[5,1,1]]);
});
