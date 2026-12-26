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
