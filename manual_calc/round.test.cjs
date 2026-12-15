const test = require('node:test');
const assert = require('node:assert/strict');
require('./engine.js');
require('./catalog.js');
require('./combinations.js');
const {estimate}=require('./opening.js');
const {book, assess, partition, totals, combine} = require('./round.js');
const options = {catalog:require('../catalog.json'),config:require('./rich-data.json')};
const gold = {quality:'1',category:'',shape:''};
const four = {quality:'',category:'',shape:'2x2'};
const mean = (scope,value) => ({...scope,value,mode:'full',unit:'coin'});
const fact = (scope,kind,value) => ({...scope,kind,value});

test('同栏互斥的线索占格超限时停止合计，只按明确的占格和数量判断',()=>{
  const c=[{c:{tiles:61,count:20},amount:123},{c:{tiles:60},amount:456}];
  assert.deepEqual(totals(c),{conflict:true,required:121});
  c[1].c.tiles=59;
  assert.equal(totals(c).amount,579);
  assert.equal(totals([{c:{shape:'2x2',count:20}},{c:{shape:'a6',count:7}}]).required,122);
});

test('富豪场全目录按件分配各品质权重，同组多款平分概率',()=>{
  const {catalog,config}=options;
  const model=global.CatalogTabs.modelDistribution(catalog,config);
  const prob=i=>model.probabilities.get(i.id);
  assert.equal(model.probabilities.size,355);
  assert.ok(catalog.every(i=>prob(i)>0));
  assert.deepEqual(config.qualityCounts,[634,3462,4868,2038,2299]);
  config.qualityCounts.forEach((n,k)=>{
    const sum=catalog.filter(i=>i.rarity===k).reduce((v,i)=>v+prob(i),0);
    assert.ok(Math.abs(sum-n/13301)<1e-10);
  });
  const group=catalog.filter(i=>i.type===1 && i.rarity===1 && i.width===2 && i.height===2 && i.price===980000);
  assert.equal(group.length,4);
  assert.equal(new Set(group.map(prob)).size,1);
});

test('收藏轮廓条件概率与本局汇总使用同一组期望价格',()=>{
  const {catalog,config}=options;
  for(const [shape,wan] of [['1x1','45.45'],['1x2','39.52'],['2x1','53.65'],['2x2','79.70']]){
    const pool=catalog.filter(i=>i.type===1 && global.CatalogTabs.matchesShape(i,shape));
    const {probabilities,mean}=global.CatalogTabs.modelDistribution(pool,config);
    assert.ok(Math.abs([...probabilities.values()].reduce((v,x)=>v+x,0)-1)<1e-10);
    assert.equal((mean/10000).toFixed(2),wan);
    assert.equal(assess({quality:'',category:'1',shape,count:2},options).amount,Math.round(2*mean));
  }
});

test('连续识别只记一次，件数和重复小数均价还原整数总价',()=>{
  const b=book();
  const frame={candidates:[mean(gold,'610384.62'),mean(gold,'120000')],latestIndex:0};
  assert.equal(b.ingest(frame,true).changed,true);
  assert.equal(b.ingest(frame,true).changed,false);
  const row=[...b.groups.values()][0];
  const initial=assess(row,options);
  assert.equal(initial.open,true);
  assert.equal(initial.n,13);
  b.ingest({facts:[fact(gold,'count',13),fact(gold,'total',7935000)]},true);
  assert.equal(b.groups.size,1);
  const final=assess(row,options);
  assert.equal(final.open,false);
  assert.equal(final.amount,7935000);
  b.ingest({facts:[fact(gold,'count',14)]},true);
  assert.equal(assess(row,options).error,true);
});

test('同维度互斥小计，跨维度由合计逻辑另算交集',()=>{
  const red={...gold,quality:'0'};
  const col={...gold,quality:'',category:'1'};
  assert.equal(partition(gold),partition(red));
  assert.notEqual(partition(gold),partition(col));
  assert.notEqual(partition(col),partition(four));
  assert.notEqual(partition({...four,shape:'a2'}),partition({...four,shape:'2x1'}));
  const sum=totals([assess({...gold,total:7900000},options),assess({...red,total:1000000},options)]);
  assert.equal(sum.amount,8900000);
  assert.equal(sum.estimated,false);
  assert.equal(assess({...gold,count:11},options).estimated,true);
  assert.equal(assess({...gold,tiles:36},options).n,11);
});

test('占格不会当作件数，选定件数更新金额，冲突时不小计',()=>{
  const row={...four,mean:mean(four,'592700')};
  assert.equal(assess(row,options).amount,1778100);
  assert.equal(assess({...row,pick:5},options).amount,2963500);
  assert.equal(assess({...row,tiles:20},options).n,5);
  assert.equal(assess({...row,tiles:19},options).error,true);
  assert.equal(totals([assess({...row,tiles:19},options)]),null);
  const delta={catalog:[{price:50,width:1,height:1},{price:100,width:2,height:2}]};
  assert.equal(assess({...four,shape:'',mean:mean(four,50),count:1,tiles:4},delta).error,true);
});

test('移除后不自动读回，清空后下一局能再次接收相同线索',()=>{
  const b=book(), frame={candidates:[mean(four,'592700')]};
  b.ingest(frame,true);
  b.remove(four);
  assert.equal(b.ingest(frame,true).changed,false);
  b.clear();
  assert.equal(b.groups.size,0);
  assert.equal(b.ingest(frame,true).changed,true);
  b.clear();
  assert.equal(b.groups.size,0);
});

const collection={quality:'',category:'1',shape:''};
const jewels={quality:'',category:'4',shape:''};
const audio={quality:'',category:'0',shape:''};
const all={quality:'',category:'',shape:''};
const red={...all,quality:'0'};
const purple={...all,quality:'2'};
const box=estimate({items:[
  {kind:1,w:2,h:1,col:3,row:3},{kind:1,w:4,h:3,col:0,row:4},{kind:1,w:2,h:2,col:4,row:6},
  {kind:4,w:1,h:1,col:9,row:0,rarity:0}
]},options);
const knownBox=estimate({items:[{kind:1,w:1,h:1,col:1,row:1,item_id:'S_003'}]},options);
const close=(a,b)=>assert.ok(Math.abs(a-b)<1e-5,a+' versus '+b);
const value=(c,v)=>({...c,total:v});
const run=(...rows)=>combine(box,rows,options);

test('开局只计收藏，珠宝均价、件数和红珠宝金额都不进账',()=>{
  const a=run({...jewels,mean:mean(jewels,314816.67),count:6},value({...jewels,quality:'0'},1850000));
  assert.equal(a.rows.length,0);
  assert.equal(a.amount,box.visible);
  assert.equal(a.net,0);
  assert.equal(combine(null,[{...jewels,count:4}],options).hasValue,false);
  assert.equal(run(value(audio,550000)).amount,box.visible+550000);
  assert.equal(combine(null,[value(audio,550000)],options).amount,550000);
});

test('收藏均价乘已经识别的件数替换原估价，低于预估也能下调',()=>{
  const a=run({...collection,mean:mean(collection,'470000')});
  assert.equal(a.rows[0].n,3);
  close(a.amount,1410000);
  assert.ok(a.net<0);
  close(run(value(collection,3240000),value(audio,350000)).amount,3590000);
  assert.equal(run({...collection,count:3,tiles:18}).net,0);
  assert.match(run({...collection,count:5}).warning,/收藏纪念/);
  assert.match(run({...gold,tiles:8}).warning,/至少 14 格/);
  assert.match(combine(knownBox,[value(gold,100000)],options).warning,/原币/);
});

test('完整收藏按实际方向校验均价，能唯一反推出品质时据此扣重',()=>{
  const clue={...collection,mean:mean(collection,'420000')};
  const wrong=run(clue);
  assert.equal(wrong.unpriced,1);
  assert.match(wrong.rows[0].note,/轮廓/);
  close(wrong.amount,box.visible);
  const vertical=estimate({items:[
    {kind:1,w:1,h:2,col:5,row:2},{kind:1,w:4,h:3,col:0,row:4},{kind:1,w:2,h:2,col:4,row:6}
  ]},options);
  // 18 + 48 + 60. Only the first two are gold.
  const two=combine(vertical,[clue,value(gold,5000000)],options);
  close(two.amount,5600000);
  close(two.rows[1].delta,4340000);
  const three=run({...collection,mean:mean(collection,'470000')},{...gold,count:10});
  assert.match(three.rows[1].explanation,/扣收藏约 3 件 · 约 7 件/);
  close(run({...collection,mean:mean(collection,'470000')},value(gold,5000000)).amount,5000000);
  // Recomputing the opening alone must not retain the temporary evidence.
  assert.match(run({...gold,count:10}).rows[0].explanation,/2.42 件/);
});

test('实际收藏占格压缩互斥线索的候选上限，同格轮廓仍能使用自己的格子',()=>{
  const equipment={...all,category:'2'};
  const choices=run({...equipment,mean:mean(equipment,'111500')}).rows[0].rows;
  assert.equal(choices[0].count,3);
  assert.ok(choices.every(row=>row.count<=102));
  const col=run({...collection,mean:mean(collection,'470000')}).rows[0];
  assert.equal(col.n,3);
});

test('已知金收藏的价格从金货总价中扣一次，同轮廓均价只替换该部分',()=>{
  const exact=combine(knownBox,[value(gold,4000000)],options);
  assert.equal(exact.base,1500000);
  assert.equal(exact.net,2500000);
  assert.equal(exact.amount,4000000);
  assert.equal(combine(knownBox,[{...gold,count:1}],options).net,0);
  const a=run({...four,count:1,total:600000});
  close(a.amount,box.visible-box.lots[2].mean+600000);
  close(run(value(all,7600000),value(gold,4500000),value(audio,620000)).amount,7600000);
});

test('混色收藏按价格贡献扣重，金件数按概率扣件数，混合估算不给珠宝计价',()=>{
  const group=box.lots[2];
  const partialGold=group.goods.filter(i=>i.rarity===1);
  const goldPrior=partialGold.reduce((v,i)=>v+i.price*i.p,0)+box.lots[0].mean+box.lots[1].mean;
  close(run(value(gold,5000000)).net,5000000-goldPrior);
  const n=2+partialGold.reduce((v,i)=>v+i.p,0);
  const pool=options.catalog.filter(i=>i.type!==1 && i.rarity===1);
  const model=global.CatalogTabs.modelDistribution(pool,options.config);
  const avg=pool.reduce((s,i)=>s+(i.type===4?0:i.price*model.probabilities.get(i.id)),0);
  const a=run({...gold,count:10});
  close(a.net,(10-n)*avg);
  assert.match(a.rows[0].explanation,/2.42 件/);
  assert.ok(run({...gold,tiles:31}).net>0);
  const two=run(value(gold,5000000),value(purple,1250000));
  close(two.net,run(value(gold,5000000)).net+run(value(purple,1250000)).net);
});

test('形状和品质只扣交集，顺序不改变合计，子集不多计',()=>{
  const g=value(gold,5000000),f=value(four,2400000);
  const a=run(g,f),b=run(f,g);
  close(a.amount,b.amount);
  assert.ok(a.amount<run(g).amount+run(f).net);
  assert.ok(a.amount>run(g).amount);
  const two=value({...all,shape:'a2'},2000000),vertical=value({...all,shape:'1x2'},800000);
  close(run(two,vertical).amount,run(two).amount);
  assert.equal(run(two,vertical).rows[1].delta,0);
  const excess=run({...gold,tiles:75},{...purple,tiles:48});
  assert.match(excess.warning,/120/);
  assert.match(run({...audio,tiles:108}).warning,/120/);
});

test('多次扫描、挑选候选件数、移除和清空都从当前证据重算',()=>{
  const b=book(),f={candidates:[mean(four,'592700')]};
  const read=()=>combine(box,b.groups.values(),options);
  b.ingest(f,true);
  const first=read();
  b.ingest(f,true);
  close(read().amount,first.amount);
  const row=[...b.groups.values()][0];
  row.pick=5;
  close(read().amount-first.amount,1185400);
  b.remove(four);
  close(read().amount,box.visible);
  b.ingest(f,true);
  assert.equal(read().rows.length,0);
  b.clear();
  assert.equal(combine(null,b.groups.values(),options).hasValue,false);
});
