const test = require('node:test');
const assert = require('node:assert/strict');
require('./engine.js');
require('./catalog.js');
require('./combinations.js');
const {book, assess, partition, totals} = require('./round.js');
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

test('按维度小计，红金可相加，收藏和金货不能相加',()=>{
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
