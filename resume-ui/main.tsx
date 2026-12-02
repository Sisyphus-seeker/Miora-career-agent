import React,{useEffect,useRef,useState} from 'react';
import {createRoot} from 'react-dom/client';
import {HeroUIProvider} from '@heroui/react';
import {MotionConfig} from 'framer-motion';
import {Toaster} from 'sonner';
import {NextIntlClientProvider} from '@/i18n/compat/client';
import messages from '@/i18n/locales/zh.json';
import {initialResumeState,blankResumeState} from '@/config/initialResumeData';
import {cloneResumeForExport,waitForResumeAssets} from '@/utils/resumeLayout';
import {exportResumeAsJson,exportResumeAsMarkdown,exportToLongPageImage,exportToLongPagePdf} from '@/utils/export';
import {store,sync,api} from './sync';
import {createMarkdownExit} from 'markdown-exit';
import {ArrowLeft, Copy, Download, PanelsTopLeft, ScanText, Undo2, Redo2, X} from 'lucide-react';
import {ResumeGallery, TemplatePicker} from './ResumeGallery';
import {ResumeWorkbench} from './ResumeWorkbench';
import {ResumeExportDialog, type ExportFormat} from './ResumeExportDialog';
import {ResumeImportChooser, ResumeProofread} from './ResumeAI';
import {openLocalPdf} from './resume-ai';
import {toMarkdown} from './resume-proof';
import {createResumeFromAIResult, toListHtml} from '@/app/app/dashboard/resumes/utils';
import {validateResume as validateAIResume} from '@/lib/resume-import-schema';
import type {ResumeData} from '@/types/resume';
import {exportResumeToBrowserPrint} from '@/utils/print';
import {filledTemplateResume} from '@/utils/templateExamples';
import './magic/src/app/globals.css';
import './theme.css';

const extraSections=[{id:'selfEvaluation',title:'个人简介'},{id:'publications',title:'论文发表'},{id:'certificates',title:'证书荣誉'}];
const defaults=()=>[...structuredClone(initialResumeState.menuSections),...extraSections.map((x,n)=>({...x,enabled:false,order:5+n,icon:''}))];
const uuid=()=>crypto.randomUUID();
function download(value:any,name:string){const a=document.createElement('a');const url=URL.createObjectURL(new Blob([typeof value==='string'?value:JSON.stringify(value,null,2)],{type:'application/json;charset=utf-8'}));a.href=url;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);}
function exportPending(){const records=[];for(let i=0;i<localStorage.length;i++){const k=localStorage.key(i);if(k?.startsWith('miora-resume-pending:'))try{records.push(JSON.parse(localStorage.getItem(k)!));}catch{}}download({resumes:records.map((x:any)=>({...x,revision:Math.max(1,x.revision),data:x.data||sync.meta.get(x.id)?.data})).filter((x:any)=>x.data)},'miora-resume-unsaved.json');}
function newResume(templateId:string,examples=false,color?:string){
 const id=store.getState().createResume(templateId,true);
 store.getState().updateResume(id,{title:'我的简历',menuSections:defaults()},{recordHistory:false});
 store.getState().setTemplate(templateId,{examples,color,initial:true});
 return id;
}
function normalize(raw:any,title:string){
 const base=structuredClone(blankResumeState) as any;
 const data={...base,...raw,id:uuid(),title:raw.title||title,createdAt:new Date().toISOString(),updatedAt:new Date().toISOString(),basic:{...base.basic,...raw.basic},globalSettings:{...base.globalSettings,...raw.globalSettings},menuSections:raw.menuSections||defaults()};
 data.basic.photoConfig={...base.basic.photoConfig,...data.basic.photoConfig};
 if(!data.basic.fieldOrder)data.basic.fieldOrder=base.basic.fieldOrder;
 data.basic.customFields=Array.isArray(data.basic.customFields)?data.basic.customFields:[];
 for(const key of ['education','experience','projects','publications','certificates'])if(!Array.isArray(data[key]))data[key]=[];
 data.customData=data.customData||{};
 data.basic.githubKey='';data.basic.githubContributionsVisible=false;
 return data;
}
async function parseImport(file:File){
 if(file.size>20_000_000)throw new Error('导入文件需小于 20 MB。');
 const title=file.name.replace(/\.[^.]+$/,'')||'导入的简历';
 if(/\.json$/i.test(file.name)){
  const value=JSON.parse(await file.text());
  const raw=value.basic?value:value.data?.basic?value.data:null;
  if(!raw)throw new Error('请选择 Magic Resume 简历 JSON。完整 miora 备份请在“数据备份”模块导入。');
  return (await api('/validate',{data:normalize(raw,title)})).data;
 }
 let text='';
 if(/\.pdf$/i.test(file.name)){
  const task=await openLocalPdf(file);
  try{
   const pdf=await task.promise;if(pdf.numPages>20)throw new Error('请导入 20 页以内的简历 PDF。');
   for(let n=1;n<=pdf.numPages;n++){
    const page=await pdf.getPage(n),content=await page.getTextContent();
    for(const item of content.items as any[])text+=item.str+(item.hasEOL?'\n':' ');
    text+='\n\n';page.cleanup();
   }
  }finally{await task.destroy();}
  if(text.trim().length<15)throw new Error('这份 PDF 没有足够的可选中文字。扫描件可选择「AI 识别 PDF」。');
 }else if(/\.(?:md|markdown|txt)$/i.test(file.name))text=await file.text();
 else throw new Error('支持 JSON、Markdown、纯文本和文字版 PDF。');
 const parser=createMarkdownExit({html:false});
 const data=normalize({title,menuSections:[{id:'basic',title:'基本信息',enabled:true,order:0,icon:''},{id:'custom-import',title:'导入内容',enabled:true,order:1,icon:''}],customData:{'custom-import':[{id:uuid(),title:'',subtitle:'',dateRange:'',description:parser.render(text),visible:true}]}},title);
 data.activeSection='custom-import';return (await api('/validate',{data})).data;
}

async function recognizePdf(file:File,result:unknown):Promise<ResumeData> {
 let extracted;
 try {extracted=validateAIResume(result).resume;}
 catch {throw new Error('模型未返回有效的简历字段，请换一个支持图片的模型或重试。');}
 const name=file.name.replace(/\.pdf$/i,'') || '导入的简历';
 const draft=createResumeFromAIResult(extracted,name);
 const selfEvaluationContent=toListHtml((result as {selfEvaluation?:unknown}).selfEvaluation);
 const menuSections=[...draft.menuSections];
 if (selfEvaluationContent) menuSections.push({id:'selfEvaluation',title:'个人简介',icon:'',enabled:true,order:menuSections.length});
 const data=normalize({...draft,certificates:[],selfEvaluationContent,menuSections},name);
 return (await api('/validate',{data})).data;
}

function ImportSummary({candidate}: {candidate:ResumeData}) {
 const join=(...parts: Array<string|undefined>)=>parts.filter(Boolean).join(' · ');
 const sections: Array<{label:string; entries:Array<{id:string; title?:string; body?:string}>}> = [
  {label:'教育经历', entries:candidate.education.map(entry=>({id:entry.id,title:join(entry.school,entry.major,entry.degree,entry.startDate,entry.endDate,entry.gpa),body:entry.description}))},
  {label:'工作经历', entries:candidate.experience.map(entry=>({id:entry.id,title:join(entry.company,entry.position,entry.date),body:entry.details}))},
  {label:'项目经历', entries:candidate.projects.map(entry=>({id:entry.id,title:join(entry.name,entry.role,entry.date),body:entry.description}))},
  {label:'论文发表', entries:(candidate.publications ?? []).map(entry=>({id:entry.id,title:join(entry.title,entry.authors,entry.venue,entry.date),body:entry.description}))},
  {label:'专业技能', entries:[{id:'skills',body:candidate.skillContent}]},
  {label:'个人简介', entries:[{id:'self-evaluation',body:candidate.selfEvaluationContent}]},
  ...Object.entries(candidate.customData).map(([id,items])=>({
   label:candidate.menuSections.find(section=>section.id===id)?.title || '自定义模块',
   entries:items.map(entry=>({id:entry.id,title:join(entry.title,entry.subtitle,entry.dateRange),body:entry.description})),
  })),
 ];
 return <div className="import-summary">
  <strong>{candidate.basic.name||candidate.title}</strong>
  {candidate.basic.title && <p>{candidate.basic.title}</p>}
  <p>{join(candidate.basic.email,candidate.basic.phone,candidate.basic.location)}</p>
  {sections.map(({label,entries},index)=>{
   const details=entries.map(entry=>({...entry,body:entry.body ? toMarkdown(entry.body) : ''}))
    .filter(entry=>entry.title || entry.body);
   return details.length>0 && <section key={index}>
    <h3>{label}</h3>
    {details.map(entry=><div key={entry.id}>
     {entry.title && <strong>{entry.title}</strong>}
     {entry.body && <p className="import-detail">{entry.body}</p>}
    </div>)}
   </section>;
  })}
 </div>;
}

async function localPdf(resume:any){
 const target=document.getElementById('resume-preview');if(!target)throw new Error('请先切换到预览，再导出。');
 await waitForResumeAssets(target);
 const copy=cloneResumeForExport(target);copy.style.width='794px';copy.style.minHeight='0';copy.style.background='white';copy.style.position='relative';copy.style.transform='none';
 const host=document.createElement('div');Object.assign(host.style,{position:'fixed',left:'-10000px',top:'0',width:'794px',background:'white'});host.append(copy);document.body.append(host);
 try{const html2pdf=(await import('html2pdf.js')).default;await html2pdf().set({margin:0,filename:(resume.title||'简历').replace(/[\\/:*?"<>|]/g,'_')+'.pdf',image:{type:'jpeg',quality:.98},html2canvas:{scale:2,logging:false,useCORS:false,backgroundColor:'#ffffff'},jsPDF:{unit:'mm',format:'a4',orientation:'portrait'},pagebreak:{mode:['css','legacy'],avoid:['h1','h2','h3']}}).from(copy).save();}finally{host.remove();}
}
function ResumeApp(){
 const state=store(),resume=state.activeResume;const [ready,setReady]=useState(false),[bootError,setBootError]=useState(''),[error,setError]=useState(''),[version,tick]=useState(0);
 const [picker,setPicker]=useState<'new'|'library'|'switch'|null>(null);
 const [importing,setImporting]=useState(false),[candidate,setCandidate]=useState<ResumeData|null>(null),[working,setWorking]=useState(false);
 const [exportOpen,setExportOpen]=useState(false),[exportRunning,setExportRunning]=useState<ExportFormat|null>(null);
 const [importOptions,setImportOptions]=useState(false),[proof,setProof]=useState(false);
 const [jump,setJump]=useState<{id:string}|undefined>();
 const input=useRef<HTMLInputElement>(null),dialog=useRef<HTMLDialogElement>(null);
 useEffect(()=>{sync.onChange=()=>tick(x=>x+1);sync.start().then(()=>setReady(true)).catch(e=>setBootError(e.message));return()=>{sync.onChange=()=>{};};},[]);
 useEffect(()=>{const d=dialog.current;if(candidate)d?.showModal();else d?.close();},[candidate]);
 useEffect(()=>{window.parent.postMessage({type:'miora-resume-mode',editing:!!resume},location.origin);},[!!resume]);
 useEffect(()=>{if(ready){(window as any).MioraResumes={flush:()=>sync.flushAll()};window.parent.postMessage({type:'miora-resume-ready'},location.origin);}},[ready]);
 const protect=async(action:()=>void|Promise<void>)=>{if(working)return;setWorking(true);setError('');try{await action();}catch(e:any){setError(e.message);}finally{setWorking(false);}};
 const list=Object.values(state.resumes).sort((a,b)=>b.updatedAt.localeCompare(a.updatedAt));
 const syncErrors=[...sync.errors.values()];
 const back=()=>protect(async()=>{await sync.flushAll();store.setState({activeResume:null,activeResumeId:null});});
 const duplicate=(id:string)=>protect(async()=>{await sync.flush(id);store.getState().duplicateResume(id);});
 const remove=(id:string)=>{const doc=state.resumes[id];if(confirm('删除“'+doc.title+'”？'))void protect(()=>sync.delete(id));};
 const upload=async(e:React.ChangeEvent<HTMLInputElement>)=>{const file=e.target.files?.[0];e.target.value='';if(!file)return;setImporting(true);setError('');try{setCandidate(await parseImport(file));}catch(e:any){setError(e.message);}finally{setImporting(false);}};
 const importRecognized=async(file:File,result:unknown)=>{
  const checked=await recognizePdf(file,result);
  setImportOptions(false);
  setCandidate(checked);
 };
 const doExport=async(format:ExportFormat)=>{
  if(!resume || exportRunning)return;
  setExportRunning(format);
  setError('');
  try {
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
  }catch(error){setError(error instanceof Error ? error.message : '简历导出失败。');}
  finally{setExportRunning(null);setExportOpen(false);}
 };
 if(!ready)return <div className="resume-boot">{bootError?<><p role="alert">{bootError}</p><button onClick={exportPending}>导出本机暂存</button><button onClick={()=>location.reload()}>重试</button></>:<p>正在打开简历…</p>}</div>;
 return <>
 <input ref={input} type="file" accept=".json,.md,.markdown,.txt,.pdf" onChange={upload} hidden/>
 {(error||syncErrors.length>0)&&<div className="resume-error" role="alert"><span>{error||syncErrors[0]}</span>{syncErrors.length>0&&<><button onClick={exportPending}>导出暂存</button><button onClick={()=>protect(()=>sync.reload())}>重新读取</button></>}<button className="icon-btn" aria-label="关闭提示" onClick={()=>setError('')}><X size={16}/></button></div>}
 {!resume?<ResumeGallery resumes={list} importing={importing}
  onCreate={()=>setPicker('new')} onTemplates={()=>setPicker('library')} onImport={()=>setImportOptions(true)}
  onOpen={id=>store.getState().setActiveResume(id)} onCopy={duplicate} onDelete={remove}/>
 :<div className="resume-editor-shell">
  <header className="editor-bar">
   <button className="icon-btn" aria-label="返回简历列表" onClick={back}><ArrowLeft size={19}/></button>
   <input className="resume-title" aria-label="简历名称" value={resume.title} maxLength={300}
    onChange={event=>store.getState().updateResumeTitle(event.target.value)}/>
   <div className="toolbar">
    <button className="icon-btn" aria-label="撤销简历修改" disabled={!state.canUndo()} onClick={()=>state.undo()}><Undo2 size={17}/></button>
    <button className="icon-btn" aria-label="重做简历修改" disabled={!state.canRedo()} onClick={()=>state.redo()}><Redo2 size={17}/></button>
    <button className="icon-btn" aria-label="复制当前简历" title="复制当前简历" disabled={working} onClick={()=>duplicate(resume.id)}><Copy size={16}/></button>
    <button onClick={()=>setPicker('switch')}><PanelsTopLeft size={16}/>切换模板</button>
    <button onClick={()=>setProof(true)}><ScanText size={16}/>校对简历</button>
    <button className="primary" onClick={()=>setExportOpen(true)}><Download size={16}/>导出</button>
   </div>
  </header>
  <ResumeWorkbench key={resume.id} resume={resume} jump={jump}/>
 </div>}
 {exportOpen && <ResumeExportDialog running={exportRunning} onClose={()=>setExportOpen(false)} onExport={doExport}/>}
 {proof && resume && <ResumeProofread resume={resume} close={()=>setProof(false)} onLocate={id=>setJump({id})}/>}
 {importOptions && <ResumeImportChooser close={()=>setImportOptions(false)}
  onLocal={()=>{input.current?.click();setImportOptions(false);}} onLookup={importRecognized}/>}
 {picker && <TemplatePicker currentTemplate={resume ? resume.templateId || 'classic' : undefined} library={picker === 'library'}
  onClose={()=>setPicker(null)} onApply={(id,examples,color)=>{
   if(resume)store.getState().setTemplate(id,{examples,color});
   else newResume(id,examples,color);
   setPicker(null);
  }}/>}
 <dialog ref={dialog} className="resume-dialog" aria-labelledby="import-heading" onCancel={()=>setCandidate(null)}>
  {candidate && <>
   <div className="dialog-heading"><h2 id="import-heading">核对导入内容</h2><button className="icon-btn" aria-label="关闭弹窗" onClick={()=>setCandidate(null)}><X size={20}/></button></div>
   <p>核对后保存为一份新简历，已有内容会保留。</p>
   <label>简历名称<input aria-label="导入简历名称" value={candidate.title} onChange={e=>setCandidate({...candidate,title:e.target.value})} maxLength={300}/></label>
   <ImportSummary candidate={candidate}/>
   <footer><button onClick={()=>setCandidate(null)}>取消</button><button className="primary" disabled={working} onClick={()=>protect(async()=>{
    const checked=(await api('/validate',{data:candidate})).data;store.getState().addResume(checked);await sync.flush(checked.id);setCandidate(null);
   })}>确认导入</button></footer>
  </>}
 </dialog>
 {!resume && <footer className="resume-credit">基于 Magic Resume · <a href="/resume-editor/license.txt" target="_blank" rel="noopener">开源许可</a></footer>}
 </>;
}
class Boundary extends React.Component<{children:React.ReactNode},{error:string}>{state={error:''};static getDerivedStateFromError(error:Error){return{error:error.message};}render(){return this.state.error?<div className="resume-error" role="alert"><span>简历暂时无法显示，当前暂存仍保留。{this.state.error}</span><button onClick={exportPending}>导出暂存</button><button onClick={()=>location.reload()}>重新打开</button></div>:this.props.children;}}
createRoot(document.getElementById('root')!).render(<NextIntlClientProvider locale="zh" messages={messages} timeZone="Asia/Shanghai"><HeroUIProvider locale="zh-CN"><MotionConfig reducedMotion="always"><Boundary><ResumeApp/></Boundary><Toaster richColors position="top-center"/></MotionConfig></HeroUIProvider></NextIntlClientProvider>);
