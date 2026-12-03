(function(){
 'use strict';
 const frame=document.getElementById('resume-frame'),loading=document.getElementById('resume-loading');
 const dock=document.querySelector('.agent-dock');
 const card=dock?.querySelector('.agent-card');
 const composer=dock?.querySelector('.agent-compose');
 let spaceUpdate=0;
 function updateBottomInset(){
  cancelAnimationFrame(spaceUpdate);
  spaceUpdate=requestAnimationFrame(()=>{
   if(!document.body.classList.contains('resume-view'))return;
   const surface=dock?.classList.contains('is-expanded') ? composer : card;
   const rect=dock?.dataset.placement==='floating' && !card?.hidden ? surface?.getBoundingClientRect() : null;
   const bounds=frame.getBoundingClientRect();
   const overlaps=rect?.height && innerHeight-rect.bottom<=32 && rect.left<bounds.right && rect.right>bounds.left;
   const clearance=overlaps ? Math.max(0,Math.min(Math.ceil(bounds.bottom-rect.top+8),Math.floor(bounds.height*.28))) : 0;
   frame.contentDocument?.documentElement.style.setProperty('--resume-agent-inset',clearance+'px');
  });
 }
 if(dock && card && composer){
  const sizing=new ResizeObserver(updateBottomInset);
  sizing.observe(frame);
  sizing.observe(card);sizing.observe(composer);
  new MutationObserver(updateBottomInset).observe(dock,{attributes:true,attributeFilter:['style','data-placement','class']});
 }
 window.addEventListener('resize',updateBottomInset);
 let ready=false,opening=null;
 const resumePage=()=>location.hash==='#resume-materials' ? 'materials' : 'resumes';
 function ensure(){
  if(ready)return Promise.resolve();if(opening)return opening;
  opening=new Promise((resolve,reject)=>{
   const timeout=setTimeout(()=>{loading.textContent='简历编辑器尚未打开，请刷新后重试。';opening=null;reject(new Error('简历编辑器暂未就绪，请稍后重试。'));},45000);
   function receive(e){if(e.origin!==location.origin||e.source!==frame.contentWindow)return;if(e.data?.type==='miora-resume-ready'){clearTimeout(timeout);ready=true;loading.hidden=true;window.removeEventListener('message',receive);resolve();}}
   window.addEventListener('message',receive);frame.src='resume-editor/'+(resumePage()==='materials' ? '#materials' : '');
  });return opening;
 }
 function showResume(){
  updateBottomInset();
  ensure().then(()=>{
   if(!document.body.classList.contains('resume-view'))return;
   updateBottomInset();
   const jobId=window.MioraUI.view.parameters.get('job');
   const jobAction=window.MioraUI.view.parameters.get('jobAction');
   frame.contentWindow.postMessage({type:'miora-resume-page',page:resumePage(),jobId,jobAction},location.origin);
  }).catch(()=>{});
 }
 window.addEventListener('miora-view-change',e=>{
  if(e.detail.view==='resume')showResume();
  else if(ready)frame.contentWindow.postMessage({type:'miora-resume-clear-job'},location.origin);
 });
 if(document.body.classList.contains('resume-view'))showResume();
 window.addEventListener('message',e=>{
  if(e.origin!==location.origin||e.source!==frame.contentWindow)return;
  const currentJob=window.MioraUI.view.parameters.get('job');
  if(e.data?.type==='miora-resume-to-job' && window.MioraUI.view.view==='resume' && currentJob && e.data.jobId===currentJob){
   const params=new URLSearchParams({id:currentJob});
   if(window.MioraUI.view.parameters.get('view')==='list')params.set('view','list');
   if(e.data.resumeId)params.set('resume',e.data.resumeId);
   if(e.data.revision)params.set('revision',String(e.data.revision));
   location.hash='jobs?'+params;
   return;
  }
  if(e.data?.type!=='miora-resume-navigate')return;
  if(e.data.page==='materials')location.hash='resume-materials';
  if(e.data.page==='resumes')location.hash='resume';
 });
 window.MioraResume={async flush(){
  const pending=Object.keys(localStorage).some(k=>k.startsWith('miora-resume-pending:'));
  if(!frame.src&&!pending)return;
  await ensure();await frame.contentWindow.MioraResumes.flush();
 }};
 window.addEventListener('daily10-issues-updated',()=>{if(ready)frame.contentWindow.postMessage({type:'miora-resume-refresh'},location.origin);});
})();
