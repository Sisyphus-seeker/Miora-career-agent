(function () {
  'use strict';
  const S=DailyStorage, esc=DailyHighlight.escape, icon=MioraUI.icon;
  const get=id=>document.getElementById(id);
  const today=()=>new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
  const asDate=day=>new Date(day+'T12:00:00+08:00');
  const addDays=(day,n)=>{const d=asDate(day);d.setUTCDate(d.getUTCDate()+n);return d.toISOString().slice(0,10);};
  const label=(day,options)=>new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',...options}).format(asDate(day));
  let selected=today(), items=[], editing=null, kind='event', writing=false;
  const dialog=get('planner-dialog'),form=get('planner-form');
  const field=name=>form.elements.namedItem(name);
  get('current-date').textContent=label(today(),{month:'long',day:'numeric',weekday:'long'});
  get('current-date').dateTime=today();
  get('greeting-date').textContent=label(today(),{year:'numeric',month:'long',day:'numeric',weekday:'long'});
  document.querySelector('.nudge-icon').innerHTML=icon('book');
  function render() {
    get('planner-date').value=selected;
    get('selected-date').textContent=label(selected,{month:'long',day:'numeric',weekday:'long'});
    const weekday=asDate(selected).getUTCDay(), monday=addDays(selected,-((weekday+6)%7));
    get('week-strip').innerHTML=Array.from({length:7},(_,n)=>{
      const day=addDays(monday,n), has=items.some(i=>i.kind==='event'&&i.date===day);
      return `<button type="button" class="week-day${day===today()?' is-today':''}${has?' has-event':''}" data-day="${day}" aria-pressed="${day===selected}" aria-label="${label(day,{month:'long',day:'numeric',weekday:'long'})}"><span>${['一','二','三','四','五','六','日'][n]}</span><b>${Number(day.slice(8))}</b></button>`;
    }).join('');
    const events=items.filter(i=>i.kind==='event'&&i.date===selected).sort((a,b)=>(a.start||'00:00').localeCompare(b.start||'00:00'));
    get('agenda-list').innerHTML=events.length?events.map(i=>`<div class="event-item"><div class="event-time">${i.start||'全天'}${i.end?'<small>'+i.end+'</small>':''}</div><button class="event-body" type="button" data-edit="${esc(i.id)}" aria-label="编辑日程：${esc(i.title)}"><strong>${esc(i.title)}</strong>${i.location?'<small>'+esc(i.location)+'</small>':''}</button></div>`).join(''):
      `<div class="empty-state">${icon('calendar')}<p>这一天还没有安排</p><small>给面试、复习或休息留一个位置。</small></div>`;
    const todos=items.filter(i=>i.kind==='todo').sort((a,b)=>(a.date||'9999').localeCompare(b.date||'9999')||a.createdAt.localeCompare(b.createdAt));
    const row=i=>`<div class="todo-item${i.done?' done':''}"><input class="todo-check" type="checkbox" data-complete="${esc(i.id)}" ${i.done?'checked':''} aria-label="${i.done?'取消完成':'完成'}：${esc(i.title)}"><button class="todo-text" type="button" data-edit="${esc(i.id)}" aria-label="编辑待办：${esc(i.title)}"><span>${esc(i.title)}</span>${i.date?'<small'+(i.date<today()&&!i.done?' class="overdue"':'')+'>'+label(i.date,{month:'long',day:'numeric'})+(i.date<today()&&!i.done?' · 已逾期':'')+'</small>':''}</button></div>`;
    const open=todos.filter(i=>!i.done),done=todos.filter(i=>i.done);
    get('todo-count').textContent=open.length?String(open.length):'';
    get('todo-list').innerHTML=open.length?open.map(row).join(''):`<div class="empty-state">${icon('check')}<p>${done.length?'今天的进步，已经记下。':'从一件小事开始'}</p><small>添加待办，完成后勾选即可。</small></div>`;
    get('completed-todos').hidden=!done.length;
    get('completed-summary').textContent='已完成（'+done.length+'）';
    get('completed-list').innerHTML=done.map(row).join('');
  }
  async function refresh() {
    if(writing) return;
    try {items=(await S.api('planner')).items;get('planner-error').textContent='';render();}
    catch(e){get('planner-error').textContent='无法读取日程与待办。'+e.message;}
  }
  function edit(type,item=null) {
    editing=item;kind=type;form.reset();get('planner-form-error').textContent='';
    get('planner-dialog-title').textContent=(item?'编辑':'新建')+(kind==='event'?'日程':'待办');
    get('planner-date-label').textContent=kind==='event'?'日期':'截止日期（可选）';
    ['event-times','event-location','all-day-hint'].forEach(id=>get(id).hidden=kind!=='event');
    field('date').required=kind==='event';
    for(const name of ['title','date','start','end','location','notes']) field(name).value=item?.[name]||(name==='date'&&kind==='event'?selected:'');
    get('delete-planner').hidden=!item;
    dialog.showModal();field('title').focus();
  }
  async function save(value) {
    const saved=await S.api('planner/item',{method:'PUT',body:JSON.stringify(value)});
    items=items.filter(i=>i.id!==saved.id);if(!saved.deleted)items.push(saved);render();return saved;
  }
  get('new-event').onclick=get('add-event').onclick=()=>edit('event');
  get('new-todo').onclick=()=>edit('todo');
  get('planner-date').onchange=e=>{if(e.target.value){selected=e.target.value;render();}};
  get('week-prev').onclick=()=>{selected=addDays(selected,-7);render();};
  get('week-next').onclick=()=>{selected=addDays(selected,7);render();};
  get('go-today').onclick=()=>{selected=today();render();};
  get('week-strip').onclick=e=>{const b=e.target.closest('[data-day]');if(b){selected=b.dataset.day;render();}};
  document.querySelector('[data-view=today]').addEventListener('click',e=>{
    const b=e.target.closest('[data-edit]');if(!b||writing)return;
    const item=items.find(i=>i.id===b.dataset.edit);if(item)edit(item.kind,item);
  });
  document.querySelector('[data-view=today]').addEventListener('change',async e=>{
    if(!e.target.matches('[data-complete]'))return;
    const item=items.find(i=>i.id===e.target.dataset.complete);if(!item)return;
    if(writing){e.target.checked=item.done;return;}
    writing=true;e.target.disabled=true;
    document.querySelectorAll('[data-complete]').forEach(c=>c.disabled=true);
    document.querySelectorAll('[data-edit]').forEach(c=>c.disabled=true);
    try{await save({...item,done:e.target.checked});get('planner-error').textContent='';}
    catch(error){e.target.checked=item.done;e.target.disabled=false;get('planner-error').textContent=error.message;}
    finally{writing=false;document.querySelectorAll('[data-complete],[data-edit]').forEach(c=>c.disabled=false);}
  });
  get('todo-quick').onsubmit=async e=>{
    e.preventDefault();if(writing||!get('todo-input').value.trim())return;
    writing=true;const button=e.target.querySelector('button');button.disabled=true;
    try{await save({id:S.token(),kind:'todo',title:get('todo-input').value,revision:0});get('todo-input').value='';get('planner-error').textContent='';}
    catch(error){get('planner-error').textContent=error.message;}
    finally{writing=false;button.disabled=false;}
  };
  form.onsubmit=async e=>{
    e.preventDefault();if(writing)return;
    writing=true;const button=form.querySelector('[type=submit]');button.disabled=true;
    const data=Object.fromEntries(new FormData(form));
    if(kind==='todo'){data.start='';data.end='';data.location='';}
    try{await save({...data,id:editing?.id||S.token(),revision:editing?.revision||0,kind,done:editing?.done||false});dialog.close();}
    catch(error){get('planner-form-error').textContent=error.message;}
    finally{writing=false;button.disabled=false;}
  };
  get('delete-planner').onclick=async()=>{
    if(writing||!editing||!confirm('删除“'+editing.title+'”？'))return;
    writing=true;get('delete-planner').disabled=true;
    try{await S.api('planner/delete',{method:'POST',body:JSON.stringify({id:editing.id,revision:editing.revision})});items=items.filter(i=>i.id!==editing.id);render();dialog.close();}
    catch(error){get('planner-form-error').textContent=error.message;}
    finally{writing=false;get('delete-planner').disabled=false;}
  };
  form.querySelectorAll('[data-close]').forEach(b=>b.onclick=()=>{if(!writing)dialog.close();});
  dialog.addEventListener('cancel',e=>{if(writing)e.preventDefault();});
  window.addEventListener('focus',refresh);
  window.addEventListener('daily10-issues-updated',refresh);
  document.addEventListener('visibilitychange',()=>{if(!document.hidden){const current=today();get('current-date').textContent=label(current,{month:'long',day:'numeric',weekday:'long'});refresh();}});
  render();refresh();
})();
