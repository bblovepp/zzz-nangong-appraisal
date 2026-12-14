(function (global) {
  'use strict';
  const labels = ['Z 红','S 金','A 紫','B 蓝','C 绿'];
  const desktop = location.protocol === 'http:' && location.hostname === '127.0.0.1' &&
    location.pathname.endsWith('/') && !!global.MeanOCR;
  const totals = pairs => pairs.reduce(([n,a],[m,b]) => [n+m,a+b],[0,0]);
  const today = () => new Date(Date.now()-new Date().getTimezoneOffset()*60000).toISOString().slice(0,10);
  function add(parent,tag,text,cls) {
    const node = document.createElement(tag);
    if (cls) node.className=cls;
    if (text != null) node.textContent=text;
    parent.append(node);
    return node;
  }
  async function request(path, body) {
    const response = await fetch(path, body === undefined ? {} : {method:'POST',body});
    const data = await response.json();
    if (!response.ok) throw new Error(data.message || '读取失败，请重试。');
    return data;
  }

  // The desktop server gets a different port on each run. Use its stable
  // per-user database there, and IndexedDB in the standalone and Android builds.
  function offlineStore() {
    const opened = new Promise((resolve,reject) => {
      const req = indexedDB.open('nangong-settlements',1);
      req.onupgradeneeded = () => {
        req.result.createObjectStore('rows',{keyPath:'id',autoIncrement:true}).createIndex('photo','digest',{unique:true});
        req.result.createObjectStore('photos');
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    async function transaction(write, fn) {
      const db = await opened;
      return new Promise((resolve,reject) => {
        const tx = db.transaction(['rows','photos'],write?'readwrite':'readonly');
        const result = fn(tx.objectStore('rows'),tx.objectStore('photos'));
        tx.oncomplete = () => resolve(result?.result);
        tx.onabort = () => reject(new Error(tx.error?.name==='ConstraintError' ?
          '这张截图已保存，请在下方记录里修改。' : '保存失败，请检查本机储存空间。'));
      });
    }
    return {
      list:async () => (await transaction(false,rows=>rows.getAll())).reverse(),
      image:id=>transaction(false,(_,photos)=>photos.get(id)),
      async change(data) {
        const {action,photo,...row} = data;
        if (photo) {
          const bytes = new TextEncoder().encode(photo);
          const hash = await crypto.subtle.digest('SHA-256',bytes);
          row.digest = Array.from(new Uint8Array(hash)).join('-');
          row.hasPhoto=true;
        }
        await transaction(true,(rows,photos) => {
          if (action==='delete') { rows.delete(row.id); photos.delete(row.id); return; }
          const req = rows.put(row);
          if (photo) req.onsuccess=()=>photos.put(photo,req.result);
        });
      }
    };
  }

  async function preview(file) {
    if (file.size > 32*1024*1024) throw new Error('截图超过 32 MB，请缩小后重试。');
    const url=URL.createObjectURL(file), image=new Image();
    try {
      image.src=url;
      await image.decode();
      const canvas=document.createElement('canvas');
      const scale=Math.min(1,2048/Math.max(image.width,image.height));
      canvas.width=Math.round(image.width*scale);
      canvas.height=Math.round(image.height*scale);
      canvas.getContext('2d').drawImage(image,0,0,canvas.width,canvas.height);
      return canvas.toDataURL('image/jpeg',.92);
    } finally { URL.revokeObjectURL(url); }
  }

  function mount(host,meanHost,money) {
    host.innerHTML = [
      '<div class="record-head"><h2>富豪场结算</h2><span class="record-summary"></span></div>',
      '<div class="record-statline"></div>',
      '<div class="record-editor"><div class="record-photo">',
      '<div class="record-tools"><button type="button" class="primary" data-pick>导入结算截图</button>',
      '<input hidden type="file" accept="image/png,image/jpeg,image/webp" multiple>',
      '<button type="button" data-zoom hidden>放大查看</button>',
      '<button type="button" data-marks hidden>显示识别框</button><small data-pending></small></div>',
      '<div class="record-drop" tabindex="0" role="button" aria-label="选择结算截图">',
      '<div class="record-placeholder"><strong>拖入截图或按 Ctrl + V 粘贴</strong>',
      '<span>支持多张图片，逐盘核对</span></div>',
      '<div class="record-stage" hidden><img alt="本盘结算截图"><div class="record-overlay" hidden></div></div></div>',
      '<p class="hint" data-help></p><p class="record-status" role="status"></p></div>',
      '<form class="record-form"><div class="record-head"><h3>核对本盘</h3><b data-sum></b></div>',
      '<table><thead><tr><th>品质</th><th>件数</th><th>总占格</th><th>格 / 件</th></tr></thead><tbody></tbody></table>',
      '<div class="fields"><label>盲盒价值 · 原币<input name="value" inputmode="numeric" placeholder="选填"></label>',
      '<label>获拍者花费 · 原币<input name="cost" inputmode="numeric" placeholder="选填"></label></div>',
      '<div class="fields"><label>结算日期<input type="date" name="day" required></label>',
      '<label>备注<input name="note" maxlength="160" placeholder="例如 南宫羽，5 收藏"></label></div>',
      '<label class="record-check" hidden><input type="checkbox" name="checked">已核对并补齐问号标出的物品</label>',
      '<div class="record-tools"><button class="primary" type="submit">确认并计入</button>',
      '<button type="button" data-hold>仅存档</button><button type="button" data-reset>清空本盘</button></div>',
      '<p class="record-error" role="alert"></p></form></div>',
      '<div class="record-head record-history"><h3>我的结算</h3><div class="record-tools">',
      '<button type="button" data-reload>刷新</button><button type="button" data-export>导出 CSV</button></div></div>',
      '<div data-list></div><p class="hint" data-storage></p>',
      '<dialog class="record-dialog"><button type="button">关闭</button><img alt="结算大图"></dialog>'
    ].join('');
    const el = q => host.querySelector(q);
    const form=el('form'), field=k=>form.elements.namedItem(k), status=el('.record-status');
    const error=el('.record-error'), stage=el('.record-stage'), img=el('.record-stage img');
    const picker=el('input[type=file]'), drop=el('.record-drop'), overlay=el('.record-overlay');
    const store=desktop ? {list:()=>request('results'),image:id=>'results/photo/'+id,
      change:data=>request('results',JSON.stringify(data))} : offlineStore();
    const inputs=labels.map((label,i) => {
      const tr=add(el('tbody'),'tr');
      add(add(tr,'td'),'span',label,'mix-chip grade-'+i);
      return ['件数','总占格'].map((suffix,j) => {
        const input=add(add(tr,'td'),'input');
        Object.assign(input,{type:'number',min:'0',max:'120',step:'1',placeholder:'0',inputMode:'numeric',name:'r'+i+j});
        input.setAttribute('aria-label',label+suffix);
        return input;
      }).concat(add(tr,'td','—'));
    });
    let rows=[], current=null, photo=null, busy=false, queue=[], dirty=false, last='';
    el('[data-help]').textContent = desktop ?
      '请导入富豪场完整结算页。自动读取右侧棋盘和左侧金额，核对后计入。' :
      '对照截图手填每种品质的件数和总占格。也可以直接手填，不附图。';
    el('[data-storage]').textContent = '平均占格合并内置 '+global.MeanCombinations.baseBoardCount+' 盘与已计入的记录。仅存档的记录不参与统计。截图以压缩副本保存在' +
      (desktop?'本机估价计算器的数据目录。':'本设备当前应用或浏览器中。清除应用数据会丢失记录。');
    if (location.href.startsWith('file:///android_asset/')) {
      el('.record-placeholder strong').textContent='点这里选择结算截图';
      el('[data-export]').hidden=true;
    }
    function message(text,warn=false) {
      status.textContent=text;status.classList.toggle('warn',warn);
    }
    function countsNow() {return inputs.map(([n,a])=>[Number(n.value),Number(a.value)]);}
    function recalc() {
      const pairs=countsNow(), [n,a]=totals(pairs);
      el('[data-sum]').textContent=n+' 件 · '+a+' / 120 格';
      el('[data-sum]').classList.toggle('warn',a>120);
      pairs.forEach(([qty,cells],i)=>inputs[i][2].textContent=qty && cells ? (cells/qty).toFixed(2) : '—');
    }
    function setCounts(counts) {
      counts.forEach(([n,a],i)=>{inputs[i][0].value=n;inputs[i][1].value=a;});
      recalc();
    }
    function lock(flag) {
      busy=flag;
      host.querySelectorAll('button,input').forEach(control=>control.disabled=flag);
      host.setAttribute('aria-busy',String(flag));
    }
    function showPhoto(src) {
      if (src) img.src=src; else img.removeAttribute('src');
      stage.hidden=!src;el('.record-placeholder').hidden=!!src;
      el('[data-zoom]').hidden=!src;
      overlay.textContent='';overlay.hidden=true;
      el('[data-marks]').hidden=true;el('[data-marks]').textContent='显示识别框';
    }
    function reset() {
      current=null;photo=null;dirty=false;form.reset();field('day').value=today();
      el('.record-form h3').textContent='核对本盘';
      el('[data-reset]').textContent=queue.length?'跳过本张':'清空本盘';
      el('[data-pending]').textContent=queue.length?'另有 '+queue.length+' 张待核对':'';
      el('.record-check').hidden=true;
      error.textContent='';message('');showPhoto(null);recalc();
    }
    function paint(data) {
      const [x,y,r,b]=data.rect;
      Object.assign(overlay.style,{left:x*100+'%',top:y*100+'%',width:(r-x)*100+'%',height:(b-y)*100+'%'});
      for (const [col,row,w,h,grade] of data.pieces) {
        const mark=add(overlay,'span',grade===null?'?':labels[grade][0],grade===null?'unclear':'');
        Object.assign(mark.style,{left:col/12*100+'%',top:row*10+'%',width:w/12*100+'%',height:h*10+'%'});
      }
      el('[data-marks]').hidden=false;
      if (data.unknown) {
        el('[data-marks]').onclick();
        el('.record-check').hidden=false;
      }
    }
    async function loadNext() {
      reset();
      if (!queue.length) return;
      const file=queue.shift();
      el('[data-pending]').textContent=queue.length?'另有 '+queue.length+' 张待核对':'';
      el('[data-reset]').textContent=queue.length?'跳过本张':'清空本盘';
      lock(true);message('正在读取截图…');
      try {
        photo=await preview(file);showPhoto(photo);dirty=true;
        if (desktop) {
          const data=await request('results/read',file);
          setCounts(data.counts);
          for (const name of ['value','cost']) field(name).value=data[name]??'';
          paint(data);
          const gaps=['value','cost'].filter(k=>!data[k]).length;
          message((data.unknown ? '有 '+data.unknown+' 处未识别，请检查问号并补正。' : '已读出棋盘，请核对各品质的件数和格数。')+
            (gaps?'未读清的金额已留空，可选填。':''), !!data.unknown);
        } else message('截图已就绪，请填写本盘数据。');
      } catch (e) {message(e instanceof TypeError ? '识别服务未响应，请重新打开桌面计算器，或直接手填。' :
          e.message || '未读到截图，请手填。',true);}
      finally {lock(false);}
    }
    function accept(files) {
      const incoming=Array.from(files).filter(f=>/^image\/(jpeg|png|webp)$/.test(f.type));
      if (!incoming.length) {message('请选择 PNG、JPEG 或 WebP 截图。',true);return;}
      queue.push(...incoming);
      if (dirty || busy || current) {
        el('[data-pending]').textContent='另有 '+queue.length+' 张待核对';
        el('[data-reset]').textContent='跳过本张';
        message('图片已排队，保存或跳过当前记录后继续。');
      } else loadNext();
    }
    function renderList() {
      const list=el('[data-list]');list.textContent='';
      if (!rows.length) add(list,'p','还没有个人结算。导入第一张截图，或手填后点「确认并计入」。','empty');
      for (const row of rows) {
        const line=add(list,'div',undefined,'record-row');
        const info=add(line,'div'), [n,a]=totals(row.counts);
        add(info,'strong',row.day+' · '+(n?n+' 件 / '+a+' 格':'待补录')+(row.value!=null?' · '+money(row.value):''));
        const chips=add(info,'div',undefined,'record-chips');
        row.counts.forEach(([qty,tiles],i)=>{if(qty)add(chips,'span',labels[i].slice(-1)+' '+qty+' 件 / '+tiles+' 格','mix-chip grade-'+i);});
        const memo=[row.cost!=null?'获拍花费 '+money(row.cost):'',row.note].filter(Boolean);
        if (memo.length) add(info,'small',memo.join(' · '));
        const tools=add(line,'div',undefined,'record-tools');
        add(tools,'span',row.active?'已计入':'仅存档',row.active?'price':'muted');
        const edit=add(tools,'button',row.hasPhoto?'看图 / 修改':'修改');
        edit.onclick=async()=>{
          if (busy || dirty || queue.length) {error.textContent='请先保存或清空正在核对的记录。';return;}
          reset();lock(true);
          try {
            current=row;el('.record-form h3').textContent='修改结算';
            for (const key of ['value','cost','note','day']) field(key).value=row[key]??'';
            setCounts(row.counts);
            if (row.hasPhoto) showPhoto(await store.image(row.id));
            el('.record-editor').scrollIntoView({block:'start'});
          } catch(e) {error.textContent=e.message;} finally {lock(false);}
        };
        const del=add(tools,'button','删除');
        del.onclick=async()=>{
          if (busy || dirty || current || queue.length) {error.textContent='请先保存或清空正在核对的记录。';return;}
          if (del.textContent==='删除') {
            del.textContent='确认删除本盘';del.classList.add('warn');
            setTimeout(()=>{del.textContent='删除';del.classList.remove('warn');},4000);return;
          }
          lock(true);
          try {await store.change({action:'delete',id:row.id,rev:row.rev});await refresh();message('已删除这盘及其截图，统计已更新。');}
          catch(e) {error.textContent=e.message;} finally {lock(false);}
        };
      }
      el('[data-export]').hidden=location.href.startsWith('file:///android_asset/')||!rows.length;
    }
    async function refresh() {
      const next=await store.list(), key=JSON.stringify(next);
      if (key===last) return;
      last=key;rows=next;
      const model=global.MeanCombinations;
      model.updateStats(rows);
      const own=model.boardCount-model.baseBoardCount;
      el('.record-summary').textContent='内置 '+model.baseBoardCount+' 盘 ＋ 个人 '+own+' 盘 · 共 '+model.countAll+' 件';
      const line=el('.record-statline');line.textContent='';
      model.stats.forEach(({mean,count},i)=>{
        const card=add(line,'div');
        add(card,'span',labels[i],'mix-chip grade-'+i);
        add(card,'strong',mean.toFixed(2)+' 格/件');
        add(card,'small',count+' 件');
      });
      renderList();
      meanHost.dispatchEvent(new Event('settlements-updated'));
    }
    function amount(key) {
      const raw=field(key).value.normalize('NFKC').trim().replaceAll(',','');
      if (!raw) return null;
      if (!/^\d{1,9}$/.test(raw)) throw new Error('金额请用原币整数填写，例如 6,815,050。');
      return Number(raw);
    }
    async function save(active) {
      if (busy || !form.reportValidity()) return;
      error.textContent='';
      try {
        const counts=countsNow(), [n,a]=totals(counts);
        if (active && !el('.record-check').hidden && !field('checked').checked) throw new Error('请核对问号区域并勾选确认，也可先选「仅存档」。');
        if (active && !n) throw new Error('请先核对件数和占格。只有截图时可先选「仅存档」。');
        if (!n && !photo && !current?.hasPhoto) throw new Error('请先导入截图或填写本盘数据。');
        for (const [i,[qty,tiles]] of counts.entries()) {
          if (tiles<qty || tiles>12*qty) throw new Error('请检查 '+labels[i]+' 的件数与总占格。');
        }
        if (a>120) throw new Error('总计 '+a+' 格，超过富豪场的 120 格，请核对。');
        const data={...current,action:'save',counts,active,day:field('day').value,note:field('note').value.trim(),
          value:amount('value'),cost:amount('cost'),photo};
        lock(true);
        await store.change(data);
        reset();await refresh();
        if (queue.length) {await loadNext();return;}
        message(active?'已计入本盘，平均占格与反推结果已更新。':'已存档，暂不参与平均占格统计。');
      } catch(e) {error.textContent=e.message || '未能保存，请重试。';}
      finally {lock(false);}
    }
    el('[data-pick]').onclick=()=>picker.click();
    picker.onchange=()=>{if(picker.files.length) accept(picker.files);picker.value='';};
    el('[data-zoom]').onclick=()=>{el('dialog img').src=img.src;el('dialog').showModal();};
    el('dialog button').onclick=()=>el('dialog').close();
    el('[data-marks]').onclick=()=>{
      overlay.hidden=!overlay.hidden;
      el('[data-marks]').textContent=overlay.hidden?'显示识别框':'隐藏识别框';
    };
    drop.onclick=()=>{if (!busy) (stage.hidden?picker:el('[data-zoom]')).click();};
    drop.onkeydown=e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();drop.click();}};
    host.ondragover=e=>{e.preventDefault();drop.classList.add('dragging');};
    host.ondragleave=()=>drop.classList.remove('dragging');
    host.ondrop=e=>{e.preventDefault();drop.classList.remove('dragging');accept(e.dataTransfer.files);};
    document.addEventListener('paste',e=>{
      if (host.hidden || !e.clipboardData?.files.length) return;
      e.preventDefault();accept(e.clipboardData.files);
    });
    form.oninput=()=>{dirty=true;error.textContent='';recalc();};
    form.onsubmit=e=>{e.preventDefault();save(true);};
    el('[data-hold]').onclick=()=>save(false);
    el('[data-reset]').onclick=()=>loadNext();
    el('[data-export]').onclick=()=>{
      const lines=[['日期','计入统计','盲盒价值','获拍花费',...labels.flatMap(l=>[l+'件数',l+'占格']),'备注'],
        ...rows.map(r=>[r.day,r.active?'是':'否',r.value,r.cost,...r.counts.flat(),r.note])];
      const csv=lines.map(r=>r.map(x=>'"'+String(x??'').replace(/^\s*[=+@-]/,"'$&").replaceAll('"','""')+'"').join(',')).join('\r\n');
      const link=document.createElement('a');
      link.href=URL.createObjectURL(new Blob(['\ufeff',csv],{type:'text/csv;charset=utf-8'}));
      link.download='富豪场结算-'+today()+'.csv';link.click();setTimeout(()=>URL.revokeObjectURL(link.href),5000);
    };
    const sync=()=>refresh().catch(()=>message('结算记录读取失败，请检查本机存储后刷新。',true));
    el('[data-reload]').onclick=sync;
    window.addEventListener('focus',()=>{if (!busy) sync();});
    reset();sync();
  }
  global.Settlements={mount};
})(globalThis);
