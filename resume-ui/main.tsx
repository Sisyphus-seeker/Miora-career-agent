import React,{useEffect,useState} from 'react';
import {createRoot} from 'react-dom/client';
import {HeroUIProvider} from '@heroui/react';
import {MotionConfig} from 'framer-motion';
import {Toaster} from 'sonner';
import {NextIntlClientProvider} from '@/i18n/compat/client';
import messages from '@/i18n/locales/zh.json';
import {cloneResumeForExport,waitForResumeAssets} from '@/utils/resumeLayout';
import {exportResumeAsJson,exportResumeAsMarkdown,exportToLongPageImage,exportToLongPagePdf} from '@/utils/export';
import {store,sync} from './sync';
import {ArrowLeft, Copy, Download, PanelsTopLeft, ScanText, Undo2, Redo2, X} from 'lucide-react';
import {ResumeGallery, TemplatePicker} from './ResumeGallery';
import {Preview,ResumeWorkbench} from './ResumeWorkbench';
import type {ResumeData} from '@/types/resume';
import {JobResumeEditor} from './JobResumeEditor';
import {ResumeExportDialog, type ExportFormat} from './ResumeExportDialog';
import {ResumeImportChooser, ResumeProofread} from './ResumeAI';
import {ResumeImportReview} from './ResumeImportReview';
import {ResumeMaterialsPage} from './ResumeMaterialsPage';
import {defaultSections,type ImportCandidate,type ImportOutcome} from './resume-import';
import {exportResumeToBrowserPrint} from '@/utils/print';
import {filledTemplateResume} from '@/utils/templateExamples';
import './magic/src/app/globals.css';
import './theme.css';

function download(value:any,name:string){const a=document.createElement('a');const url=URL.createObjectURL(new Blob([typeof value==='string'?value:JSON.stringify(value,null,2)],{type:'application/json;charset=utf-8'}));a.href=url;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);}
function exportPending(){const records=[];for(let i=0;i<localStorage.length;i++){const k=localStorage.key(i);if(k?.startsWith('miora-resume-pending:'))try{records.push(JSON.parse(localStorage.getItem(k)!));}catch{}}download({resumes:records.map((x:any)=>({...x,revision:Math.max(1,x.revision),data:x.data||sync.meta.get(x.id)?.data})).filter((x:any)=>x.data)},'miora-resume-unsaved.json');}
function newResume(templateId:string,examples=false,color?:string){
 const id=store.getState().createResume(templateId,true);
 store.getState().updateResume(id,{title:'我的简历',menuSections:defaultSections()},{recordHistory:false});
 store.getState().setTemplate(templateId,{examples,color,initial:true});
 return id;
}
type ResumePage = 'resumes'|'materials';
const currentPage = ():ResumePage => location.hash === '#materials' ? 'materials' : 'resumes';
function navigateResume(page:ResumePage) {
 if (window.parent === window) location.hash = page === 'materials' ? 'materials' : '';
 else window.parent.postMessage({type:'miora-resume-navigate',page},location.origin);
}
async function localPdf(resume:any){
 const target=document.getElementById('resume-preview');if(!target)throw new Error('请先切换到预览，再导出。');
 await waitForResumeAssets(target);
 const copy=cloneResumeForExport(target);copy.style.width='794px';copy.style.minHeight='0';copy.style.background='white';copy.style.position='relative';copy.style.transform='none';
 const host=document.createElement('div');Object.assign(host.style,{position:'fixed',left:'-10000px',top:'0',width:'794px',background:'white'});host.append(copy);document.body.append(host);
 try{const html2pdf=(await import('html2pdf.js')).default;await html2pdf().set({margin:0,filename:(resume.title||'简历').replace(/[\\/:*?"<>|]/g,'_')+'.pdf',image:{type:'jpeg',quality:.98},html2canvas:{scale:2,logging:false,useCORS:false,backgroundColor:'#ffffff'},jsPDF:{unit:'mm',format:'a4',orientation:'portrait'},pagebreak:{mode:['css','legacy'],avoid:['h1','h2','h3']}}).from(copy).save();}finally{host.remove();}
}
async function exportDocument(resume:ResumeData,format:ExportFormat){
 const options={elementId:'resume-preview',title:resume.title,pagePadding:resume.globalSettings.pagePadding||0,fontFamily:resume.globalSettings.fontFamily,errorMessage:'简历导出失败，请重试。'};
 if(format==='json')exportResumeAsJson({resume,errorMessage:options.errorMessage});
 else if(format==='md')exportResumeAsMarkdown({resume:filledTemplateResume(resume),errorMessage:options.errorMessage});
 else if(format==='png')await exportToLongPageImage(options);
 else if(format==='long-pdf')await exportToLongPagePdf(options);
 else if(format==='print'){
  const preview=document.getElementById(options.elementId);
  if(!preview)throw new Error('请先打开简历预览。');
  await exportResumeToBrowserPrint(preview,options.pagePadding,options.fontFamily);
 }else await localPdf(resume);
}

function JobResumePreview({query}:{query:string}){
 const embedded=new URLSearchParams(query).get('embedded')==='1';
 const [resume,setResume]=useState<ResumeData>();
 const [error,setError]=useState('');
 const [exportOpen,setExportOpen]=useState(false);
 const [running,setRunning]=useState<ExportFormat|null>(null);
 useEffect(()=>{
  const controller=new AbortController();
  void fetch('/api/jobs/resume?'+query,{signal:controller.signal,cache:'no-store'}).then(async response=>{
   const value=await response.json();
   if(!response.ok)throw new Error(value.error);
   setResume(value.data);
  }).catch(error=>{if(!controller.signal.aborted)setError(error.message);});
  return()=>controller.abort();
 },[query]);
 const rendered=React.useMemo(()=>resume ? {...filledTemplateResume(resume),templateExamples:false} : undefined,[resume]);
 return <div className={'resume-editor-shell' + (embedded ? ' job-embedded-preview' : '')}>
  <header className="editor-bar"><h1 className="resume-title">{resume?.title || '简历预览'}</h1>
   {resume && <div className="toolbar"><button onClick={()=>setExportOpen(true)}><Download size={16}/>导出</button></div>}
  </header>
  {error && <p className="resume-error" role="alert">{error}</p>}
  {resume && rendered ? <div className="workbench-area"><Preview resume={rendered}/></div> : !error && <p className="resume-boot" role="status">正在读取简历…</p>}
  {exportOpen && resume && <ResumeExportDialog running={running} onClose={()=>setExportOpen(false)} onExport={async format=>{
   if(running)return;
   setRunning(format);
   setError('');
   try{await exportDocument(rendered ?? resume,format);}
   catch(error){setError(error instanceof Error ? error.message : '简历导出失败。');}
   finally{setRunning(null);setExportOpen(false);}
  }}/>}
 </div>;
}

function ResumeApp(){
 const state=store(),resume=state.activeResume;const [ready,setReady]=useState(false),[bootError,setBootError]=useState(''),[error,setError]=useState(''),[version,tick]=useState(0);
 const [picker,setPicker]=useState<'new'|'library'|'switch'|null>(null);
 const [candidate,setCandidate]=useState<ImportCandidate|null>(null),[working,setWorking]=useState(false);
 const [page,setPage]=useState(currentPage);
 const [jobId,setJobId]=useState('');
 const [jobAction,setJobAction]=useState('');
 const [jobResumeId,setJobResumeId]=useState('');
 const [importOutcome,setImportOutcome]=useState<ImportOutcome>();
 const [materialRevision,setMaterialRevision]=useState(0);
 const [showImportOnly,setShowImportOnly]=useState(false);
 const [exportOpen,setExportOpen]=useState(false),[exportRunning,setExportRunning]=useState<ExportFormat|null>(null);
 const [importOrigin,setImportOrigin]=useState<ResumePage>();
 const [reviewing,setReviewing]=useState(false),[proof,setProof]=useState(false);
 const [jump,setJump]=useState<{id:string}|undefined>();
 useEffect(()=>{sync.onChange=()=>tick(x=>x+1);sync.start().then(()=>setReady(true)).catch(e=>setBootError(e.message));return()=>{sync.onChange=()=>{};};},[]);
 useEffect(()=>{
  const changeHash=()=>setPage(currentPage());
  const showPage=(event:MessageEvent)=>{
   if(event.origin!==location.origin||event.source!==window.parent)return;
   if(event.data?.type==='miora-resume-clear-job'){
    if(jobId){setImportOrigin(undefined);setCandidate(null);setReviewing(false);setPicker(null);}
    setJobId('');
    return;
   }
   if(event.data?.type!=='miora-resume-page')return;
   if(event.data.page==='resumes'||event.data.page==='materials')setPage(event.data.page);
   setJobId(typeof event.data.jobId==='string' ? event.data.jobId : '');
   setJobAction(event.data.jobAction==='upload' ? 'upload' : '');
  };
  window.addEventListener('hashchange',changeHash);
  window.addEventListener('message',showPage);
  return()=>{window.removeEventListener('hashchange',changeHash);window.removeEventListener('message',showPage);};
 },[jobId]);
 useEffect(()=>{window.parent.postMessage({type:'miora-resume-mode',editing:page==='resumes'&&!!resume},location.origin);},[page,!!resume]);
 useEffect(()=>{if(ready){(window as any).MioraResumes={flush:()=>sync.flushAll()};window.parent.postMessage({type:'miora-resume-ready'},location.origin);}},[ready]);
 const protect=async(action:()=>void|Promise<void>)=>{if(working)return;setWorking(true);setError('');try{await action();}catch(e:any){setError(e.message);}finally{setWorking(false);}};
 const list=Object.values(state.resumes).sort((a,b)=>b.updatedAt.localeCompare(a.updatedAt));
 const syncErrors=[...sync.errors.values()];
 const leaveEditor=async()=>{await sync.flushAll();store.setState({activeResume:null,activeResumeId:null});};
 const returnToJob=(record?:{id:string;revision:number})=>{
  window.parent.postMessage({type:'miora-resume-to-job',jobId,resumeId:record?.id,revision:record?.revision},location.origin);
  setPicker(null);
  setJobId('');
  setJobResumeId('');
 };
 useEffect(()=>{
  if(!jobId)return;
  let current=true;
  setJobResumeId('');
  setError('');
  setWorking(true);
  void sync.flushAll().then(()=>{
   if(!current)return;
   store.setState({activeResume:null,activeResumeId:null});
   if(jobAction==='upload'){
    setCandidate(null);
    setReviewing(false);
    setImportOrigin('resumes');
   }else setPicker('new');
  }).catch(error=>{if(current)setError(error.message);})
    .finally(()=>{if(current)setWorking(false);});
  return()=>{current=false;setWorking(false);};
 },[jobId,jobAction]);
 const back=()=>protect(async()=>{
  await leaveEditor();
  if(jobId)returnToJob();
 });
 const saveToJob=()=>protect(async()=>{
  await sync.flush(jobResumeId);
  const record=sync.meta.get(jobResumeId);
  if(!record || record.deleted)throw new Error('简历尚未保存成功，请重试。');
  store.setState({activeResume:null,activeResumeId:null});
  returnToJob(record);
 });
 const backFromMaterials=()=> {
  if (!resume) navigateResume('resumes');
  else void protect(async()=>{await leaveEditor();navigateResume('resumes');});
 };
 const duplicate=(id:string)=>protect(async()=>{await sync.flush(id);store.getState().duplicateResume(id);});
 const remove=(id:string)=>{const doc=state.resumes[id];if(confirm('删除“'+doc.title+'”？'))void protect(()=>sync.delete(id));};
 const closeImport=()=>{setImportOrigin(undefined);setCandidate(null);setReviewing(false);};
 const startImport=(origin:ResumePage)=>{setImportOutcome(undefined);setShowImportOnly(false);setImportOrigin(origin);};
 const closeImportFlow=()=>{
  closeImport();
  if(jobId && jobAction==='upload')returnToJob();
 };
 const finishImport=(outcome:ImportOutcome)=>{
  closeImport();
  if(jobId && jobAction==='upload' && outcome.document){
   returnToJob(outcome.document);
   return;
  }
  setImportOutcome(outcome);
  if(outcome.kind){
   setMaterialRevision(value=>value+1);
   if(!outcome.resumeCreated && page!=='materials')navigateResume('materials');
  }
 };
 const showImportedMaterials=()=>{
  setShowImportOnly(true);
  setMaterialRevision(value=>value+1);
  if(page!=='materials')navigateResume('materials');
 };
 const importSummary=importOutcome && [
  importOutcome.resumeCreated ? '简历已创建' : '素材导入完成',
  importOutcome.materialIds.length ? `新增 ${importOutcome.added} · 更新 ${importOutcome.updated} · 复用 ${importOutcome.reused}` : '',
  importOutcome.skipped ? `跳过 ${importOutcome.skipped} 项` : '',
  importOutcome.merged ? `合并 ${importOutcome.merged} 条重复内容` : '',
 ].filter(Boolean).join(' · ');
 const doExport=async(format:ExportFormat)=>{
  if(!resume || exportRunning)return;
  setExportRunning(format);
  setError('');
  try {
   await exportDocument(resume,format);
  }catch(error){setError(error instanceof Error ? error.message : '简历导出失败。');}
  finally{setExportRunning(null);setExportOpen(false);}
 };
 if(!ready)return <div className="resume-boot">{bootError?<><p role="alert">{bootError}</p><button onClick={exportPending}>导出本机暂存</button><button onClick={()=>location.reload()}>重试</button></>:<p>正在打开简历…</p>}</div>;
 return <div className="resume-app-layout">
 {(error||syncErrors.length>0)&&<div className="resume-error" role="alert"><span>{error||syncErrors[0]}</span>{syncErrors.length>0&&<><button onClick={exportPending}>导出暂存</button><button onClick={()=>protect(()=>sync.reload())}>重新读取</button></>}<button className="icon-btn" aria-label="关闭提示" onClick={()=>setError('')}><X size={16}/></button></div>}
 {importSummary && <div className="material-notice"><span role="status">{importSummary}</span>
  {Boolean(importOutcome?.materialIds.length) && !showImportOnly && <button onClick={showImportedMaterials}>查看本次导入</button>}
  <button className="icon-btn" aria-label="关闭结果提示" onClick={()=>{setImportOutcome(undefined);setShowImportOnly(false);}}><X size={16}/></button>
 </div>}
 {jobId && (!resume || resume.id!==jobResumeId) && <div className="toolbar"><button disabled={working} onClick={()=>returnToJob()}>返回岗位</button></div>}
 {page==='materials' ? <ResumeMaterialsPage key={materialRevision} onBack={backFromMaterials} onImport={()=>startImport('materials')}
  initialKind={importOutcome?.kind} importedIds={showImportOnly ? importOutcome?.materialIds : undefined}
  onShowAll={()=>setShowImportOnly(false)}/> : <>
 {!resume?<ResumeGallery resumes={list}
  onCreate={()=>setPicker('new')} onTemplates={()=>setPicker('library')} onImport={()=>startImport('resumes')}
  onMaterials={()=>navigateResume('materials')}
  onOpen={id=>store.getState().setActiveResume(id)} onCopy={duplicate} onDelete={remove}/>
 :<div className="resume-editor-shell">
  <header className="editor-bar">
   <button className="icon-btn" aria-label={jobId ? '返回岗位' : '返回简历列表'} onClick={back}><ArrowLeft size={19}/></button>
   <input className="resume-title" aria-label="简历名称" value={resume.title} maxLength={300}
    onChange={event=>store.getState().updateResumeTitle(event.target.value)}/>
   <div className="toolbar">
    <button className="icon-btn" aria-label="撤销简历修改" disabled={!state.canUndo()} onClick={()=>state.undo()}><Undo2 size={17}/></button>
    <button className="icon-btn" aria-label="重做简历修改" disabled={!state.canRedo()} onClick={()=>state.redo()}><Redo2 size={17}/></button>
    <button className="icon-btn" aria-label="复制当前简历" title="复制当前简历" disabled={working} onClick={()=>duplicate(resume.id)}><Copy size={16}/></button>
    <button onClick={()=>setPicker('switch')}><PanelsTopLeft size={16}/>切换模板</button>
    <button onClick={()=>setProof(true)}><ScanText size={16}/>校对简历</button>
    <button className="primary" onClick={()=>setExportOpen(true)}><Download size={16}/>导出</button>
    {jobId && resume.id===jobResumeId && <button className="primary" disabled={working} onClick={saveToJob}>保存并用于投递</button>}
   </div>
  </header>
  <ResumeWorkbench key={resume.id} resume={resume} jump={jump}/>
 </div>}
 {exportOpen && <ResumeExportDialog running={exportRunning} onClose={()=>setExportOpen(false)} onExport={doExport}/>}
 {proof && resume && <ResumeProofread resume={resume} close={()=>setProof(false)} onLocate={id=>setJump({id})}/>}
 {picker && <TemplatePicker currentTemplate={resume ? resume.templateId || 'classic' : undefined} library={picker === 'library'}
  onClose={()=>{setPicker(null);if(jobId && !resume)returnToJob();}} onApply={(id,examples,color)=>{
   if(resume)store.getState().setTemplate(id,{examples,color});
   else {
    const created=newResume(id,examples,color);
    if(jobId)setJobResumeId(created);
   }
   setPicker(null);
  }}/>}
 {!resume && <footer className="resume-credit">基于 Magic Resume · <a href="/resume-editor/license.txt" target="_blank" rel="noopener">开源许可</a></footer>}
 </>}
 {importOrigin && <ResumeImportChooser close={closeImportFlow} visible={!reviewing} forMaterials={importOrigin==='materials'}
  hasDraft={!!candidate} onContinue={()=>setReviewing(true)} onCandidate={draft=>{setCandidate(draft);setReviewing(true);}}/>}
 {candidate && <ResumeImportReview key={candidate.resume.id} candidate={candidate} close={closeImportFlow} visible={reviewing}
  forMaterials={importOrigin==='materials'} forJob={!!jobId && jobAction==='upload'} onBack={()=>setReviewing(false)} onSave={finishImport}/>}
 </div>;
}
class Boundary extends React.Component<{children:React.ReactNode},{error:string}>{state={error:''};static getDerivedStateFromError(error:Error){return{error:error.message};}render(){return this.state.error?<div className="resume-error" role="alert"><span>简历暂时无法显示，当前暂存仍保留。{this.state.error}</span><button onClick={exportPending}>导出暂存</button><button onClick={()=>location.reload()}>重新打开</button></div>:this.props.children;}}
createRoot(document.getElementById('root')!).render(<NextIntlClientProvider locale="zh" messages={messages} timeZone="Asia/Shanghai"><HeroUIProvider locale="zh-CN"><MotionConfig reducedMotion="always"><Boundary>{location.search.startsWith('?job-preview&') ? <JobResumePreview query={location.search.slice(13)}/> : new URLSearchParams(location.search).has('jobOptimize') ? <JobResumeEditor query={location.search}/> : <ResumeApp/>}</Boundary><Toaster richColors position="top-center"/></MotionConfig></HeroUIProvider></NextIntlClientProvider>);
