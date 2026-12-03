import {useEffect,useRef,useState} from 'react';
import {ArrowLeft} from 'lucide-react';
import {EditPanel} from '@/components/editor/EditPanel';
import type {ResumeData} from '@/types/resume';
import {filledTemplateResume} from '@/utils/templateExamples';
import {Preview} from './ResumeWorkbench';
import {ResumeModal} from './ResumeMaterials';
import {store} from './sync';

type ResumeRef = {id:string;revision:number;title:string};
type Job = {id:string;revision:number;company:string;title:string;jd:string;resume:ResumeRef};
type Suggestion = {kind:'rewrite'|'project'|'question';target?:string;label?:string;id?:string;name?:string;
  original?:string;replacement?:string;description?:string;jd:string;reason:string};
type Mutation = {id:string;revision:number;action:string;mutationId:string};
type Receipt = {job:Job;data?:ResumeData;committedRevision:number};
const editorFields = new Set(['activeSection','updatedAt','draggingProjectId']);
const sameContent = (a:ResumeData|null,b:ResumeData|null) => a===b || !!(a && b &&
  Object.keys({...a,...b}).every(key=>editorFields.has(key) || a[key as keyof ResumeData]===b[key as keyof ResumeData]));
const currentResume = () => store.getState().activeResume;

function loadDraft(data:ResumeData) {
  const resume={...data,activeSection:data.menuSections.some(section=>section.id===data.activeSection) ?
    data.activeSection : data.menuSections[0]?.id || 'basic'};
  store.setState({activeResume:resume,activeResumeId:resume.id,resumes:{[resume.id]:resume},history:{},future:{}});
  return resume;
}

async function api<T>(url:string,options?:RequestInit):Promise<T> {
  const response=await fetch(url,options);
  const value=await response.json();
  if(!response.ok)throw Object.assign(new Error(value.error || '请求失败，请重试。'),{status:response.status});
  return value;
}

function sectionFor(suggestion:Suggestion) {
  return suggestion.kind==='project' ? 'projects' : suggestion.target?.split(':')[0];
}

function labelFor(suggestion:Suggestion) {
  return suggestion.label || suggestion.name ||
    (suggestion.kind==='question' ? '待补充事实' : suggestion.target==='skills' ? '技能' : '改写建议');
}

export function JobResumeEditor({query}:{query:string}) {
  const params=new URLSearchParams(query);
  const id=params.get('jobOptimize') || '';
  const backParams=new URLSearchParams({id});
  if(params.get('view')==='list')backParams.set('view','list');
  const backHash='#jobs?'+backParams;
  const backUrl='/index.html'+backHash;
  const resume=store(state=>state.activeResume);
  const jobRef=useRef<Job|null>(null), saved=useRef<ResumeData|null>(null);
  const flight=useRef<Promise<void>|null>(null), operations=useRef<Mutation & Record<string,unknown>>();
  const model=useRef<{id:string;controller:AbortController}|null>(null);
  const reviewed=useRef<{revision:number;data:ResumeData}|null>(null);
  const busy=useRef(false), timer=useRef<ReturnType<typeof setTimeout>>();
  const [ready,setReady]=useState(false), [error,setError]=useState(''), [status,setStatus]=useState('');
  const [tab,setTab]=useState<'edit'|'ai'>('edit'), [facts,setFacts]=useState('');
  const [suggestions,setSuggestions]=useState<Suggestion[]>([]), [opened,setOpened]=useState(0);
  const [warnings,setWarnings]=useState<string[]>([]);
  const [focus,setFocus]=useState(0), [adopted,setAdopted]=useState<number[]>([]);
  const [running,setRunning]=useState(false), [saving,setSaving]=useState(false);
  const [,setSavedDraft]=useState<ResumeData>();
  const [editTarget,setEditTarget]=useState<string>();
  const [dialog,setDialog]=useState(false), [title,setTitle]=useState('');

  function cancel() {
    const request=model.current;
    model.current=null;
    if(!request)return;
    request.controller.abort();
    void fetch('/api/agent/cancel',{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({id:request.id}),keepalive:true}).catch(()=>{});
  }

  useEffect(()=>{
    const controller=new AbortController();
    void api<{job:Job;data:ResumeData}>('/api/jobs/editor?id='+encodeURIComponent(id),{signal:controller.signal})
      .then(result=>{
        if(controller.signal.aborted)return;
        jobRef.current=result.job;
        saved.current=loadDraft(result.data);
        setReady(true);
      }).catch(failure=>{if(!controller.signal.aborted)setError(failure.message);});
    window.addEventListener('pagehide',cancel);
    return()=>{controller.abort();cancel();clearTimeout(timer.current);window.removeEventListener('pagehide',cancel);};
  },[id]);

  async function mutate(action:string,payload:Record<string,unknown>) {
    const job=jobRef.current!;
    const values={id:job.id,revision:job.revision,action,...payload};
    const previous=operations.current;
    const reuse=previous && Object.keys(values).every(key=>previous[key]===values[key]);
    const body=reuse ? previous : {...values,mutationId:crypto.randomUUID()};
    operations.current=body;
    try {
      const receipt=await api<Receipt>('/api/jobs',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
      if(receipt.job.revision!==receipt.committedRevision)throw new Error('岗位已更新，请重新打开优化页。');
      jobRef.current=receipt.job;
      operations.current=undefined;
      return receipt;
    } catch(failure) {
      if((failure as {status?:number}).status)operations.current=undefined;
      throw failure;
    }
  }

  async function flush() {
    clearTimeout(timer.current);
    while(flight.current)await flight.current;
    const snapshot=currentResume();
    if(!snapshot || sameContent(snapshot,saved.current))return;
    const save=(async()=>{
      await mutate('editor_save',{data:snapshot});
      saved.current=snapshot;
      setSavedDraft(snapshot);
      setStatus('草稿已保存');
    })();
    flight.current=save;
    try{await save;}finally{flight.current=null;}
  }

  useEffect(()=>{
    if(!ready || !resume || sameContent(resume,saved.current))return;
    timer.current=setTimeout(()=>{
      if(busy.current)return;
      void flush().catch(failure=>setError(failure.message));
    },500);
    return()=>clearTimeout(timer.current);
  },[resume,ready]);

  useEffect(()=>{
    const protect=(event:BeforeUnloadEvent)=>{
      if (sameContent(currentResume(),saved.current)) return;
      event.preventDefault();
      event.returnValue='';
    };
    window.addEventListener('beforeunload',protect);
    return()=>window.removeEventListener('beforeunload',protect);
  },[]);

  async function act(operation:()=>Promise<void>) {
    if(busy.current)return;
    busy.current=true;
    setSaving(true);
    setError('');
    try{await operation();}catch(failure){
      setError(failure instanceof Error ? failure.message : '操作未完成，请重试。');
    }finally{
      busy.current=false;
      setSaving(false);
    }
  }

  function goBack() {
    cancel();
    setRunning(false);
    void act(async()=>{await flush();returnToJob();});
  }

  async function analyze() {
    if(busy.current || model.current || !jobRef.current)return;
    const request={id:'job-'+crypto.randomUUID(),controller:new AbortController()};
    model.current=request;
    setTab('ai');
    setRunning(true);
    setError('');
    setWarnings([]);
    try{
      await flush();
      const snapshot=currentResume();
      const job=jobRef.current;
      if(!snapshot || !job || !sameContent(snapshot,saved.current))throw new Error('请等待草稿保存后再生成。');
      request.controller.signal.throwIfAborted();
      const response=await fetch('/api/jobs/assist',{method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({requestId:request.id,id,revision:job.revision,resume:job.resume,task:'optimize',editor:true,facts}),
        signal:request.controller.signal});
      if(!response.ok)throw new Error((await response.json()).error || '分析失败，请重试。');
      const messages=(await response.text()).trim().split('\n').filter(Boolean).map(line=>JSON.parse(line));
      const failure=messages.find(message=>message.type==='error');
      if(failure)throw new Error(failure.message);
      const result=messages.find(message=>message.type==='result')?.value;
      if(model.current!==request)return;
      if(!result || result.requestId!==request.id || result.binding?.jobId!==id || result.binding.revision!==job.revision ||
        result.binding.resume?.id!==job.resume.id || result.binding.resume.revision!==job.resume.revision)
        throw new Error('未收到与当前简历匹配的建议，请重试。');
      if(jobRef.current?.revision!==job.revision || !sameContent(snapshot,currentResume()))
        throw new Error('分析期间草稿已变化，请重新生成建议。');
      reviewed.current={revision:job.revision,data:snapshot};
      setSuggestions(result.suggestions);
      setWarnings(Array.isArray(result.warnings) ? result.warnings.filter((item:unknown)=>typeof item==='string') : []);
      setAdopted([]);
      setOpened(0);
      setFocus(value=>value+1);
      setStatus(result.suggestions.length ? '' : '这份简历暂无可采纳的建议。');
    }catch(failure){
      if(model.current===request)setError(failure instanceof Error ? failure.message : '分析失败，请重试。');
    }finally{
      if(model.current===request){model.current=null;setRunning(false);}
    }
  }

  function adopt(index:number) {
    const suggestion=suggestions[index];
    if(!suggestion || suggestion.kind==='question')return;
    void act(async()=>{
      const context=reviewed.current;
      if(!context || !sameContent(context.data,currentResume()) || jobRef.current?.revision!==context.revision)
        throw new Error('草稿已变化，请重新生成建议。');
      if(flight.current)await flight.current;
      if(jobRef.current?.revision!==context.revision || !sameContent(context.data,currentResume()))
        throw new Error('草稿已变化，请重新生成建议。');
      const receipt=await mutate('editor_apply',{suggestion});
      if(!receipt.data)throw new Error('已提交修改，请重新打开优化页确认草稿。');
      const data=loadDraft({...receipt.data,activeSection:currentResume()?.activeSection || 'basic'});
      saved.current=data;
      reviewed.current={revision:receipt.job.revision,data};
      setAdopted(items=>[...items,index]);
      setFocus(value=>value+1);
      setStatus('建议已采纳，草稿已保存');
    });
  }

  function chooseSection(section:string, entryId?:string) {
    if(resume?.menuSections.some(item=>item.id===section))store.getState().setActiveSection(section);
    setEditTarget(entryId);
    setTab('edit');
    if(entryId)requestAnimationFrame(()=>document.querySelector<HTMLElement>(
      '[data-editor-entry-id="'+CSS.escape(entryId)+'"]')?.scrollIntoView({block:'nearest'}));
  }

  function editSuggestion(suggestion:Suggestion) {
    const section=sectionFor(suggestion);
    if(!section)return;
    const index=Number(suggestion.target?.split(':')[1]);
    const entryId=(section==='projects' || section==='experience') && Number.isInteger(index)
      ? resume?.[section]?.[index]?.id : undefined;
    chooseSection(section,entryId);
  }

  function returnToJob() {
    if(window.parent!==window)window.parent.location.hash=backHash;
    else window.location.href=backUrl;
  }

  function confirmDelivery(saveToLibrary:boolean) {
    if(saveToLibrary && !title.trim()){setError('请填写简历名称。');return;}
    cancel();
    setRunning(false);
    void act(async()=>{
      await flush();
      await mutate('editor_commit',{saveToLibrary,...(saveToLibrary ? {title:title.trim()} : {})});
      if(saveToLibrary)window.parent.dispatchEvent(new Event('daily10-issues-updated'));
      returnToJob();
    });
  }

  if(!ready || !resume || !jobRef.current) return <section className="job-editor-shell">
    <a href={backUrl} target="_parent">返回岗位</a>
    {error ? <p role="alert" className="resume-error">{error}</p> : <p role="status">正在读取简历草稿…</p>}
  </section>;

  const job=jobRef.current;
  const fresh=!!reviewed.current && sameContent(resume,reviewed.current.data) && reviewed.current.revision===job.revision;
  const active=suggestions[opened];
  const review=fresh && suggestions.length ? {
    points:suggestions.map((suggestion,index)=>({index,kind:suggestion.kind,target:suggestion.target,label:labelFor(suggestion)})),
    active:opened,focus,source:resume,onSelect:(index:number)=>{setOpened(index);setFocus(value=>value+1);setTab('ai');},
  } : undefined;
  const draftStatus = saving ? '正在保存…' : !sameContent(resume,saved.current) ? '有未保存的修改' : status;
  return <main className="job-editor-shell">
    <header className="job-editor-header">
      <div className="toolbar">
        <button className="icon-btn" type="button" onClick={goBack} aria-label="返回岗位" disabled={saving}><ArrowLeft size={18}/></button>
        <div><h1>优化简历</h1><p>{job.company} · {job.title}</p></div>
      </div>
      <div className="toolbar">
        <span className="job-draft-status" role="status">{draftStatus}</span>
        <button className="primary" type="button" disabled={saving} onClick={()=>{
          const suffix=' · '+job.company+' '+job.title;
          setError('');setTitle((resume.title.endsWith(suffix) ? resume.title : resume.title+suffix).slice(0,300));setDialog(true);
        }}>确认投递简历</button>
      </div>
    </header>
    {error && !dialog && <p className="resume-error" role="alert">{error}
      {!sameContent(resume,saved.current) && <button type="button" onClick={()=>void act(flush)}>重试保存</button>}</p>}
    <div className="job-editor-columns">
      <section aria-label="实时简历预览" className="job-editor-preview">
        <Preview resume={{...filledTemplateResume(resume),templateExamples:false}} review={review}/>
      </section>
      <section aria-label="简历编辑与优化" className="job-editor-right">
        <nav className="job-editor-tabs" aria-label="优化简历操作">
          <button type="button" aria-pressed={tab==='edit'} onClick={()=>setTab('edit')}>编辑简历</button>
          <button type="button" aria-pressed={tab==='ai'} onClick={()=>setTab('ai')}>JD 优化建议</button>
        </nav>
        {tab==='edit' ? <div className="job-editor-edit">
          <label>简历模块<select value={resume.activeSection} disabled={saving} onChange={event=>chooseSection(event.target.value)}>
            {[...resume.menuSections].sort((a,b)=>a.order-b.order).map(item=>
              <option key={item.id} value={item.id}>{item.title}</option>)}
          </select></label>
          <div className="job-editor-fields" ref={element=>{if(element)element.inert=saving;}}><EditPanel key={editTarget} focusEntryId={editTarget}/></div>
        </div> : <div className="job-editor-suggestions">
          <details><summary>查看岗位描述（JD）</summary><p>{job.jd}</p></details>
          <details open={active?.kind==='question' || undefined}>
            <summary>补充事实</summary>
            <label className="job-editor-facts">可补充真实职责、技术细节或成果数据
              <textarea rows={3} maxLength={2000} value={facts} onChange={event=>setFacts(event.target.value)}/>
            </label>
          </details>
          <div className="toolbar">
            <button className="primary" type="button" disabled={running || saving} onClick={()=>void analyze()}>
              {running ? '正在分析…' : '根据 JD 优化'}
            </button>
            {running && <button type="button" onClick={()=>{cancel();setRunning(false);}}>取消</button>}
          </div>
          {warnings.map((warning,index)=><p role="status" key={index}>{warning}</p>)}
          {suggestions.length>0 && !fresh && <p role="status">编辑稿已更新。请重新生成建议。</p>}
          {fresh && active && <>
            <div className="job-suggestion-navigation">
              {suggestions.map((item,index)=><button key={index} type="button" aria-label={labelFor(item)}
                aria-pressed={index===opened} onClick={()=>{setOpened(index);setFocus(value=>value+1);}}>{index+1}</button>)}
            </div>
            <article className="job-suggestion-card">
              <h2>{labelFor(active)}</h2>
              <dl><dt>JD 要求</dt><dd>{active.jd}</dd>
                {active.kind==='rewrite' && <><dt>简历原文</dt><dd>{active.original}</dd><dt>建议改法</dt><dd>{active.replacement}</dd></>}
                {active.kind==='project' && <><dt>项目素材</dt><dd>{active.description}</dd></>}
                <dt>{active.kind==='question' ? '待确认' : '理由'}</dt><dd>{active.reason}</dd></dl>
              <div className="toolbar">
                {active.kind!=='question' && <button className="primary" type="button" disabled={saving || running || adopted.includes(opened)}
                  onClick={()=>adopt(opened)}>{adopted.includes(opened) ? '已采纳' : '采纳建议'}</button>}
                {sectionFor(active) && <button type="button" onClick={()=>editSuggestion(active)}>去编辑</button>}
              </div>
            </article>
          </>}
        </div>}
      </section>
    </div>
    {dialog && <ResumeModal title="确认投递简历" close={()=>{setDialog(false);setError('');}} busy={saving} className="job-editor-confirm">
      <form className="job-confirm-content" onSubmit={event=>{event.preventDefault();confirmDelivery(true);}}>
        <label>存入简历库时使用的名称<input autoFocus maxLength={300} value={title} onChange={event=>setTitle(event.target.value)}/></label>
        <p>确认后，岗位详情会显示这版简历。你可以前往招聘原站发送。</p>
        {error && <p className="resume-error" role="alert">{error}</p>}
        <div className="toolbar">
          <button type="button" disabled={saving} onClick={()=>confirmDelivery(false)}>仅投递</button>
          <button className="primary" type="submit" disabled={saving || !title.trim()}>保存并投递</button>
        </div>
      </form>
    </ResumeModal>}
  </main>;
}

