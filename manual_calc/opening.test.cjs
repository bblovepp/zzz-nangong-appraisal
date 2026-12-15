const test = require('node:test');
const assert = require('node:assert/strict');
require('./catalog.js');
const {estimate,conflict} = require('./opening.js');
const context = {catalog:require('../catalog.json'),config:require('./rich-data.json')};
const lot = (row,col,w,h,kind=1,rarity=null)=>({row,col,w,h,kind,rarity});
const opening = [lot(0,8,2,2,4),lot(2,10,2,2,4),lot(3,2,2,1),lot(3,7,1,1,4),
  lot(4,0,4,3),lot(4,7,1,2,4),lot(6,4,2,2),lot(6,6,2,2,4),lot(7,3,1,2,4),
  lot(7,8,1,1,4),lot(7,10,2,1,4),lot(8,10,2,1,4),lot(9,5,1,1,4)];

test('开局仅计三件收藏，另外十件珠宝和未知格不参与计价',()=>{
  const m=estimate({items:opening},context);
  assert.equal(m.count,3);
  assert.equal(m.complete,true);
  assert.equal(m.tiles,18);
  assert.equal(Math.round(m.visible/100),20217);
  for(const g of m.lots){
    assert.ok(Math.abs(g.goods.reduce((v,i)=>v+i.p,0)-1)<1e-9);
    assert.ok(Math.abs(g.goods.reduce((v,i)=>v+i.p*i.price,0)-g.mean)<1e-6);
  }
});

test('只识别 13 格时，另外 107 格不产生金额，遮挡前后相同物品估值一致',()=>{
  const items=[lot(0,0,4,3),{...lot(4,0,1,1),item_id:'S_003'}];
  const single=estimate({items:[items[0]]},context);
  for (const covered of [false,true]) {
    const m=estimate({items,covered},context);
    assert.equal(m.tiles,13);
    assert.equal(m.count,2);
    assert.equal(m.visible,single.visible+1500000);
    assert.equal(Math.round(m.visible/100),21883);
    assert.equal(m.complete,!covered);
    for(const key of ['unknown','rate','rest','total']) assert.ok(!(key in m));
  }
});

test('遮挡时只显示完整可见的货，虚线、重叠或重复项不能多加',()=>{
  const m=estimate({covered:true,items:[...opening,...opening,lot(4,1,1,1),
    {...lot(0,0,1,1),partial:true}]},context);
  assert.equal(m.count,3);
  assert.equal(Math.round(m.visible/100),20217);
  assert.equal(m.complete,false);
  assert.equal(m.tiles,18);
});

test('具体物品用标价，带品质时按颜色筛选，无法匹配的轮廓不计价',()=>{
  const m=estimate({items:[{...lot(0,0,1,1),item_id:'S_003'},lot(0,1,2,2,1,0)]},context);
  const [known,red]=m.lots;
  assert.equal(known.mean,1500000);
  assert.equal(known.goods[0].p,1);
  assert.ok(red.goods.length>0 && red.goods.every(i=>i.rarity===0));
  const bad=estimate({items:[lot(0,0,1,1,1,0)]},context);
  assert.equal(bad.complete,false);
  assert.equal(bad.visible,0);
  assert.equal(bad.tiles,0);
  assert.equal(bad.missing,1);
});

test('同一格重复读不累加，两个不同轮廓重叠会提示核对',()=>{
  const m=estimate({items:[...opening,...opening]},context);
  assert.equal(m.count,3);
  assert.equal(Math.round(m.visible/100),20217);
  const bad=estimate({items:[...opening,lot(4,1,1,2)]},context);
  assert.equal(bad.complete,false);
  assert.match(conflict(bad,[]),/同一格/);
});

test('收藏数量核对忽略珠宝，遮挡时只校验已知下限',()=>{
  const m=estimate({items:opening},context);
  const col={category:'1',quality:'',shape:'',count:3,tiles:18};
  const jewel={category:'4',quality:'',shape:'',count:10,tiles:23};
  assert.equal(conflict(m,[col,jewel,{category:'',quality:'1',shape:'',count:10}]),'');
  assert.match(conflict(m,[{...col,count:4}]),/收藏纪念.*3 件.*4 件/);
  assert.equal(conflict(m,[{...jewel,tiles:25}]),'');
  assert.match(conflict(m,[{quality:'',category:'',shape:'a2',count:0}]),/1 件.*0 件/);
  const clipped=estimate({items:opening,covered:true},context);
  assert.equal(conflict(clipped,[col,jewel]),'');
  assert.equal(conflict(clipped,[{...jewel,count:6}]),'');
  assert.equal(Math.round(m.visible/100),20217);
});

test('红珠宝和其他品类不抢收藏格位，也不影响完整性',()=>{
  const m=estimate({items:[lot(4,0,1,1,4,0),lot(4,0,1,2,0),...opening]},context);
  assert.equal(m.count,3);
  assert.equal(m.overlap,false);
  assert.equal(m.complete,true);
  assert.equal(Math.round(m.visible/100),20217);
});
