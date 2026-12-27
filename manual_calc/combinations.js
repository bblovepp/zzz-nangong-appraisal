(function (global) {
  'use strict';

  const cells = item => item.width * item.height;
  const dimensions = item => item.width + '×' + item.height;
  // Each row is [number of items, occupied tiles] in Z/S/A/B/C order.
  const {tiles:baseline, boardCount:baseBoardCount} = global.AuctionData?.config ?? require('./rich-data.json');
  const stats = [];
  let countAll, meanAll, boardCount;
  function updateStats(rows) {
    const included = rows.filter(r => r.active);
    boardCount = baseBoardCount + included.length;
    baseline.forEach(([count,tiles],i) => {
      for (const row of included) {
        count += row.counts[i][0];
        tiles += row.counts[i][1];
      }
      stats[i] = {count,tiles,mean:tiles/count};
    });
    countAll = stats.reduce((s,r) => s + r.count,0);
    meanAll = stats.reduce((s,r) => s + r.tiles,0) / countAll;
  }
  updateStats([]);

  function areaEstimator(pool, cap) {
    const sizes = pool.map(cells);
    const minSize = Math.min(...sizes), maxSize = Math.max(...sizes);
    const grade = pool.every(i => i.rarity === pool[0].rarity) ? pool[0].rarity : null;
    return (n, group) => {
      const low = n * minSize, high = Math.min(cap,n * maxSize);
      if (low === high) return {lo:low,hi:low,method:'固定占格',exact:true};
      // A price interval's endpoint examples do not describe the whole interval.
      if (group && group.complete) {
        const estimates = group.examples.map(e => {
          const target = group.kind === 'rarity'
            ? e.mix.reduce((s,[k,qty]) => s + stats[k].mean * qty,0)
            : n * stats[grade].mean;
          // Project the estimate onto the closest total this mix can actually occupy.
          let best = e.min;
          for (let a = e.min+1; a <= e.max; a++) {
            if (Math.abs(a-target) <= Math.abs(best-target) && (e.areaMask & (1n << BigInt(a)))) best = a;
          }
          return best;
        });
        const lo = Math.min(...estimates), hi = Math.max(...estimates);
        const exact = group.examples.every(e => e.min === lo && e.max === lo);
        return {lo,hi,exact,method:exact ? '组合确定' : grade === null ? '按品质搭配' : '按品质均值'};
      }
      const value = Math.round(n * (grade === null ? meanAll : stats[grade].mean));
      const method = grade === null ? '全场均值' : '按品质均值';
      if (value > high || value < low) return {lo:low,hi:high,method,baseline:value};
      return {lo:value,hi:value,method};
    };
  }
  const groupKeys = {
    rarity: item => item.rarity,
    type: item => item.type,
    shape: dimensions,
    price: item => item.price
  };

  // At a fixed price and group, a smaller item can replace a larger one.
  // Keep all the shapes for the actual area bounds and the item examples.
  function create(pool, cap) {
    const kind = Object.keys(groupKeys).find(k => new Set(pool.map(groupKeys[k])).size > 1) || 'price';
    const key = groupKeys[kind];
    const groups = new Map();
    const byIndex = pool.map(item => {
      const id = item.price + '/' + key(item);
      if (!groups.has(id)) groups.set(id, {price:item.price, label:key(item), items:[]});
      const group = groups.get(id);
      group.items.push(item);
      return group;
    });
    const options = [...groups.values()].sort((a,b) => b.price - a.price);
    for (const option of options) {
      option.items.sort((a,b) => cells(a) - cells(b));
      option.areas = [...new Set(option.items.map(cells))];
      option.min = option.areas[0];
      option.max = option.areas[option.areas.length - 1];
    }
    const floor = options[options.length - 1].price;
    const smallest = Math.min(...options.map(o => o.min));

    // A shape may jump from one to four tiles. A clipped maximum must itself be reachable.
    const mask = (1n << BigInt(cap + 1)) - 1n;
    function tileMask(path) {
      let reachable = 1n;
      for (const {areas} of path) {
        let next = 0n;
        for (const a of areas) next |= reachable << BigInt(a);
        reachable = next;
      }
      return reachable & mask;
    }

    // Prefer distinct goods when same-price substitutions fit the remaining space.
    function example(path, min) {
      const used = new Map(), quantities = new Map(), upgrades = [];
      for (const option of path) {
        const index = used.get(option) || 0;
        used.set(option, index + 1);
        const base = option.items[0], next = option.items[index];
        if (index && next) upgrades.push({base,next,extra:cells(next) - option.min});
        quantities.set(base, (quantities.get(base) || 0) + 1);
      }
      let area = min;
      for (const {base,next,extra} of upgrades.sort((a,b) => a.extra - b.extra)) {
        if (area + extra > cap) break;
        quantities.set(base, quantities.get(base) - 1);
        quantities.set(next, 1);
        area += extra;
      }
      const goods = [...quantities].sort(([a],[b]) => b.price - a.price || a.rarity - b.rarity);
      return {goods,area};
    }

    // The solver's proof always comes first. Bounded enumeration adds alternative
    // compositions without changing which totals or counts the solver accepts.
    function describe(indices, total, budget = 80000) {
      const results = new Map();
      let peakLow = Infinity, peakHigh = 0;
      function record(path) {
        const counts = new Map();
        let min = 0, peak = 0;
        for (const option of path) {
          counts.set(option.label, (counts.get(option.label) || 0) + 1);
          min += option.min;
          peak = Math.max(peak, option.price);
        }
        peakLow = Math.min(peakLow, peak);
        peakHigh = Math.max(peakHigh, peak);
        const mix = [...counts].sort(([a],[b]) => kind === 'shape' ? a.localeCompare(b)
          : kind === 'price' ? b - a : a - b);
        const signature = JSON.stringify(mix);
        const prev = results.get(signature);
        const areaMask = tileMask(path);
        const max = areaMask.toString(2).length - 1;
        const sample = example(path, min);
        if (prev) {
          prev.areaMask |= areaMask;
          prev.min = Math.min(prev.min, min);
          prev.max = Math.max(prev.max, max);
          if (sample.goods.length > prev.goods.length ||
              (sample.goods.length === prev.goods.length && sample.area < prev.area)) Object.assign(prev, sample);
        } else results.set(signature, {mix,min,max,areaMask,...sample});
      }
      record(indices.map(i => byIndex[i]));
      const path = [];
      let complete = true;
      function visit(start, count, target, space) {
        const ceiling = target - (count - 1) * floor;
        for (let i = start; i < options.length; i++) {
          if (--budget < 0 || results.size >= 12) { complete = false; return; }
          const option = options[i];
          if (option.price * count < target) break;
          if (option.price > ceiling || option.min + (count - 1) * smallest > space) continue;
          path.push(option);
          if (count === 1) {
            record(path);
            budget -= 2 * path.length;
          } else visit(i, count - 1, target - option.price, space - option.min);
          path.pop();
          if (!complete) return;
        }
      }
      visit(0,indices.length,total,cap);
      return {kind, complete, examples:[...results.values()], peakLow, peakHigh};
    }
    return describe;
  }

  // Produce a single witness for one shape, keeping each known position
  // (including duplicates) in its own slot. Failure within this work budget
  // is inconclusive; never show a catalogue-only witness as a board match.
  function boardExample(slots,total) {
    if (!slots.length || slots.some(a=>!a.length)) return null;
    const choices=slots.map(a=>{
      const byPrice=new Map();
      for (const i of a) if (!byPrice.has(i.price) || byPrice.get(i.price).p<i.p) byPrice.set(i.price,i);
      return [...byPrice.values()].sort((a,b)=>b.p-a.p);
    }).sort((a,b)=>a.length-b.length);
    const n=choices.length, min=[...Array(n),0], max=min.slice();
    for (let k=n-1;k>=0;k--) {
      min[k]=min[k+1]+Math.min(...choices[k].map(i=>i.price));
      max[k]=max[k+1]+Math.max(...choices[k].map(i=>i.price));
    }
    const path=[], failed=choices.map(()=>new Set());
    let budget=300000;
    function visit(k,left) {
      if (k===n) return left===0;
      if (left<min[k] || left>max[k] || failed[k].has(left)) return false;
      for (const i of choices[k]) {
        if (--budget<0) return false;
        path[k]=i;
        if (visit(k+1,left-i.price)) return true;
      }
      failed[k].add(left);
      return false;
    }
    if (!visit(0,total)) return null;
    const quantities=new Map(), mix=new Map();
    for (const i of path) {
      const entry=quantities.get(i.id) || [i,0];
      entry[1]++;
      quantities.set(i.id,entry);
      mix.set(i.rarity,(mix.get(i.rarity)||0)+1);
    }
    return {kind:'rarity',complete:false,examples:[{
      goods:[...quantities.values()].sort(([a],[b])=>b.price-a.price),
      mix:[...mix].sort(([a],[b])=>a-b),area:path.reduce((n,i)=>n+cells(i),0)
    }]};
  }

  // Joint likelihood of an exact group value and an outstanding number of
  // tiles of one quality. Each slot is a distinct object, not a catalogue
  // entry. Keep repeated lots independent and prune unreachable price sums.
  function priceByTiles(slots,total,limit) {
    if (!Number.isSafeInteger(total) || total<=0 || limit<0 || limit>120 ||
        !slots.length || slots.some(a=>!a.length)) return null;
    const stride=total+1;
    const order=slots.slice().sort((a,b)=>a.length-b.length);
    const bounds=order.map(a=>[Math.min(...a.map(i=>i.price)),Math.max(...a.map(i=>i.price))]);
    let lo=bounds.reduce((n,b)=>n+b[0],0), hi=bounds.reduce((n,b)=>n+b[1],0);
    let mass=new Map([[0,1]]), budget=8000000;
    for (const [j,choices] of order.entries()) {
      lo-=bounds[j][0]; hi-=bounds[j][1];
      const next=new Map();
      if ((budget-=mass.size*choices.length)<0) return null;
      for (const [key,weight] of mass) {
        const price=key%stride, used=(key-price)/stride;
        for (const i of choices) {
          const value=price+i.price, tiles=used+i.tiles;
          if (value+lo>total || value+hi<total || tiles>limit) continue;
          const k=tiles*stride+value;
          next.set(k,(next.get(k)||0)+weight*i.p);
          if (next.size>160000) return null;
        }
      }
      if (!next.size) return null;
      mass=next;
    }
    const odds=Array.from({length:limit+1},(_,k)=>mass.get(k*stride+total)||0);
    const scale=odds.reduce((a,b)=>a+b,0);
    return scale ? odds.map(p=>p/scale) : null;
  }

  global.MeanCombinations = {create, stats, updateStats, areaEstimator, baseBoardCount, priceByTiles, boardExample,
    get countAll() {return countAll;}, get meanAll() {return meanAll;}, get boardCount() {return boardCount;}};
  if (typeof module !== 'undefined' && module.exports) module.exports = global.MeanCombinations;
})(typeof globalThis === 'undefined' ? window : globalThis);
