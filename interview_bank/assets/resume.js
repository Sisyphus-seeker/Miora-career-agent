(function(){
 'use strict';
 const frame=document.getElementById('resume-frame'),loading=document.getElementById('resume-loading');
 const dock=document.querySelector('.agent-dock');
 const card=dock?.querySelector('.agent-card');
 const composer=dock?.querySelector('.agent-compose');
 let spaceUpdate=0;
 function fitBottomSpace(){
  cancelAnimationFrame(spaceUpdate);
  spaceUpdate=requestAnimationFrame(()=>{
   if(!document.body.classList.contains('resume-view'))return;
   const surface=dock?.classList.contains('is-expanded') ? composer : card;
   const rect=dock?.dataset.placement==='floating' && !card?.hidden ? surface?.getBoundingClientRect() : null;
   const clearance=rect?.height && innerHeight-rect.bottom<=32 ? Math.ceil(innerHeight-rect.top+8) : 10;
   document.body.style.setProperty('--resume-bottom-space',clearance+'px');
  });
 }
 if(dock && card && composer){
  const sizing=new ResizeObserver(fitBottomSpace);
  sizing.observe(card);sizing.observe(composer);
  new MutationObserver(fitBottomSpace).observe(dock,{attributes:true,attributeFilter:['style','data-placement','class']});
 }
 window.addEventListener('resize',fitBottomSpace);
 let ready=false,opening=null;
 function ensure(){
  if(ready)return Promise.resolve();if(opening)return opening;
  opening=new Promise((resolve,reject)=>{
   const timeout=setTimeout(()=>{loading.textContent='简历编辑器尚未打开，请刷新后重试。';opening=null;reject(new Error('简历编辑器暂未就绪，请稍后重试。'));},45000);
   function receive(e){if(e.origin!==location.origin||e.source!==frame.contentWindow)return;if(e.data?.type==='miora-resume-ready'){clearTimeout(timeout);ready=true;loading.hidden=true;window.removeEventListener('message',receive);resolve();}}
   window.addEventListener('message',receive);frame.src='resume-editor/';
  });return opening;
 }
 window.addEventListener('miora-view-change',e=>{if(e.detail.view==='resume'){fitBottomSpace();ensure().catch(()=>{});}});
 if(location.hash==='#resume'){fitBottomSpace();ensure().catch(()=>{});}
 window.MioraResume={async flush(){
  const pending=Object.keys(localStorage).some(k=>k.startsWith('miora-resume-pending:'));
  if(!frame.src&&!pending)return;
  await ensure();await frame.contentWindow.MioraResumes.flush();
 }};
 window.addEventListener('daily10-issues-updated',()=>{if(ready)frame.contentWindow.postMessage({type:'miora-resume-refresh'},location.origin);});
})();
