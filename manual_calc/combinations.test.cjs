const test = require('node:test');
const assert = require('node:assert/strict');
const catalog = require('../catalog.json');
const engine = require('./engine.js');
const {create,stats,countAll,meanAll,areaEstimator} = require('./combinations.js');
const jewelry = catalog.filter(item => item.type === 4);
const prices = pool => pool.map(i => ({p:i.price, a:i.width*i.height}));

test('个人结算按件数合并，重新读取、停用及删除均不重复累计', () => {
  const model = require('./combinations.js');
  const row = {active:true,counts:[[0,0],[1,4],[12,48],[3,6],[0,0]]};
  try {
    for (let i=0;i<2;i++) {
      model.updateStats([row,{...row,active:false}]);
      assert.equal(model.boardCount,198);
      assert.equal(model.countAll,6840);
      assert.equal(model.meanAll,20306/6840);
      assert.equal(model.stats[2].mean,7497/2599);
      assert.equal(model.areaEstimator(catalog.filter(i=>i.rarity===2),120)(11).lo,32);
    }
  } finally {model.updateStats([]);}
  assert.equal(model.boardCount,197);
  assert.equal(model.countAll,6824);
  assert.equal(model.stats[2].mean,7449/2587);
});

test('富豪场按件统计占格，估计值使用完整精度', () => {
  assert.equal(countAll,6824);
  assert.equal(meanAll,20248/6824);
  assert.deepEqual(stats.map(x => x.mean.toFixed(2)),['3.42', '3.40', '2.88', '2.71', '2.49']);
  const byGrade = k => areaEstimator(catalog.filter(i => i.rarity === k),120);
  assert.deepEqual(stats.map((_,k) => byGrade(k)(11).lo),[38, 37, 32, 30, 27]);
  assert.equal(byGrade(1)(7).lo,24);
  assert.equal(byGrade(2)(5).lo,14);
  assert.equal(areaEstimator(catalog,120)(12).lo,36);
  assert.equal(areaEstimator(catalog,28)(12).baseline,36);
  const fixed = areaEstimator(catalog.filter(i => i.width*i.height === 2),120)(11);
  assert.ok(fixed.exact && fixed.lo === 22 && fixed.hi === 22);
});

test('占格估计跳过不可达格数，价格范围不采用端点搭配', () => {
  const pool = [{price:100,rarity:2,width:1,height:1},{price:100,rarity:2,width:2,height:2},
    {price:110,rarity:3,width:2,height:1}];
  const describe = create(pool,120);
  const estimate = areaEstimator(pool,120);
  assert.equal(estimate(1,describe([0],100)).lo,4);
  assert.equal(estimate(1,describe([2],110)).lo,2);
  assert.equal(estimate(1).lo,3);
  const small = create(pool,3);
  assert.equal(areaEstimator(pool,3)(1,small([0],100)).lo,1);
});

function check(pool, cap, n, total, indices, budget) {
  assert.equal(indices.length, n);
  assert.equal(indices.reduce((s,i) => s + pool[i].price, 0), total);
  const result = create(pool,cap)(indices,total,budget);
  assert.ok(result.examples.length);
  for (const e of result.examples) {
    assert.equal(e.goods.reduce((s,[,q]) => s + q, 0), n);
    assert.equal(e.goods.reduce((s,[i,q]) => s + i.price*q, 0), total);
    assert.equal(e.goods.reduce((s,[i,q]) => s + i.width*i.height*q, 0), e.area);
    assert.ok(e.min <= e.area && e.area <= e.max && e.max <= cap);
    assert.ok(e.goods.every(([i]) => pool.includes(i)));
  }
  return result;
}

test('珠宝饰品的两种六件搭配和十种九件搭配', () => {
  const {rows} = engine.solve({items:prices(jewelry),average:'314816.67'});
  assert.equal(rows.length,39);
  const [six,nine] = rows;
  const a = check(jewelry,120,6,1888900,six.witness);
  assert.ok(a.complete);
  const estimate = areaEstimator(jewelry,120)(6,a);
  assert.equal(estimate.lo,18);
  assert.equal(estimate.hi,19);
  assert.equal(a.peakLow,1500000);
  assert.equal(a.peakHigh,1500000);
  assert.deepEqual(a.examples.map(e => [e.mix,e.min,e.max]), [
    [[[0,1],[1,2],[2,1],[3,2]],6,20],
    [[[0,1],[1,2],[2,1],[4,2]],6,22]
  ]);
  const b = check(jewelry,120,9,2833350,nine.witness);
  assert.ok(b.complete);
  assert.equal(b.examples.length,10);
  assert.ok(b.examples.every(e => new Map(e.mix).get(0) === 2));
  assert.equal(check(jewelry,120,9,2833350,nine.witness,1).complete,false);
});

test('同价物品只计入可达到的最大占格', () => {
  const pool = [{price:100,rarity:1,width:1,height:1},{price:100,rarity:1,width:2,height:2}];
  const a = check(pool,6,2,200,[0,0]);
  assert.equal(a.kind,'shape');
  assert.ok(a.complete);
  assert.deepEqual(a.examples.map(e => e.max).sort(),[2,5]);
  pool.push({price:50,rarity:2,width:1,height:1});
  const b = check(pool,6,2,200,[0,0]);
  assert.equal(b.kind,'rarity');
  assert.equal(b.examples[0].max,5);
});

test('小数和末位的两端各自给出符合筛选的物品', () => {
  const purple = catalog.filter(i => i.rarity === 2);
  for (const [mode,tail] of [['fraction','.50'],['lastDigit','5']]) {
    const {rows} = engine.solveTail({items:prices(purple),mode,tail,maxArea:40,maxCount:15});
    assert.ok(rows.some(r => r.verified && r.lo !== r.hi));
    for (const r of rows.filter(r => r.verified)) {
      for (const [price,witness] of [[r.lo,r.lowWitness],[r.hi,r.highWitness]]) {
        assert.equal(check(purple,40,r.n,price,witness).kind,'type');
      }
    }
  }
});

test('精确金额下按剩余格数加权，重复物品独立计入，金额无解时不硬套',()=>{
  const {priceByTiles}=require('./combinations.js');
  const choices=[{price:10,tiles:2,p:.2},{price:10,tiles:0,p:.3},{price:15,tiles:0,p:.5}];
  const slots=[choices,choices];
  const result=priceByTiles(slots,20,4);
  for (const [k,p] of [.36,0,.48,0,.16].entries()) assert.ok(Math.abs(result[k]-p)<1e-10);
  assert.deepEqual(priceByTiles(slots,30,2),[1,0,0]);
  assert.equal(priceByTiles(slots,35,2),null);
  assert.equal(priceByTiles([[choices[0]]],10,1),null);
});
