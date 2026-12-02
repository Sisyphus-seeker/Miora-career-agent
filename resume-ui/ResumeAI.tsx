import {useEffect, useRef, useState, type ReactNode} from 'react';
import {Sparkles, X} from 'lucide-react';
import type {ResumeData} from '@/types/resume';
import {pdfImages, useResumeModels, useResumeTask} from './resume-ai';
import {changeProofField, fromMarkdown, proofFields, toMarkdown, type ProofIssue} from './resume-proof';
import {store} from './sync';

function Modal({title,close,children}: {title:string; close:()=>void; children:ReactNode}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(()=>{dialog.current?.showModal();},[]);

  return <dialog ref={dialog} className="resume-dialog resume-ai-dialog" aria-label={title}
    onCancel={event=>{event.preventDefault();close();}}>
    <div className="dialog-heading">
      <h2>{title}</h2><button className="icon-btn" aria-label="关闭" onClick={close}><X size={19}/></button>
    </div>
    {children}
  </dialog>;
}

function ModelPicker({models,disabled}: {models:ReturnType<typeof useResumeModels>; disabled:boolean}) {
  return <div className="resume-ai-model">
    <label>使用模型
      <select value={models.model} disabled={disabled || models.profiles.length === 0}
        onChange={event=>models.select(event.target.value)}>
        {models.profiles.length === 0 && <option value="">{models.loading ? '读取模型中…' : '暂无已配置的模型'}</option>}
        {models.profiles.map(profile=><option key={profile.id} value={profile.id}>{profile.name} · {profile.model}</option>)}
      </select>
    </label>
    {models.error && <p role="alert">{models.error}</p>}
    {!models.loading && !models.error && models.profiles.length === 0 && <p>请先在 miora 的「模型设置」中配置模型。</p>}
  </div>;
}

export function ResumePolishButton({value,onApply}: {value:string; onApply:(html:string)=>void}) {
  const [original,setOriginal] = useState<string|null>(null);
  return <>
    <button className="resume-polish-button" type="button" disabled={!value || !toMarkdown(value)}
      onClick={()=>setOriginal(value)}><Sparkles size={14}/>AI 润色</button>
    {original !== null && <PolishDialog original={original} current={value} onApply={onApply} close={()=>setOriginal(null)}/>}
  </>;
}

function PolishDialog({original,current,close,onApply}: {
  original:string; current:string; close:()=>void; onApply:(html:string)=>void;
}) {
  const models = useResumeModels('polish');
  const request = useResumeTask();
  const [requirements,setRequirements] = useState('');
  const [draft,setDraft] = useState('');
  const [completed,setCompleted] = useState(false);
  const content = toMarkdown(original);
  const changed = current !== original;
  async function polish() {
    setDraft('');
    setCompleted(false);
    const result = await request.run<string>('polish',models.model,()=>({content,requirements:requirements.trim()}),
      part=>setDraft(value=>value+part));
    if (result !== undefined) {setDraft(result);setCompleted(true);}
  }
  return <Modal title="AI 润色" close={close}>
    <p>开始后只会把下面这个字段和你的润色要求发送给所选模型。</p>
    <ModelPicker models={models} disabled={request.running}/>
    <div className="resume-polish-panes">
      <section><h3>原文</h3><pre>{content}</pre></section>
      <section><h3>建议稿</h3><pre aria-label="润色建议">{draft || '开始润色后在这里查看。'}</pre></section>
    </div>
    <label>润色要求（可选）<textarea rows={2} maxLength={1000} value={requirements} disabled={request.running}
      onChange={event=>setRequirements(event.target.value)}/></label>
    {request.error && <p role="alert" className="resume-ai-error">{request.error}</p>}
    {changed && <p role="alert" className="resume-ai-error">原文已修改，请关闭后重新打开润色。</p>}
    <footer>
      {request.running ? <button onClick={request.cancel}>停止润色</button>
        : <button disabled={!models.model || changed} onClick={polish}>{draft ? '重新润色' : '开始润色'}</button>}
      <button className="primary" disabled={!completed || request.running || changed} onClick={()=>{onApply(fromMarkdown(draft));close();}}>应用到字段</button>
    </footer>
  </Modal>;
}

export function ResumeProofread({resume,close,onLocate}: {resume:ResumeData; close:()=>void; onLocate:(id:string)=>void}) {
  const models = useResumeModels('proofread');
  const request = useResumeTask();
  const [scan,setScan] = useState<{issues:ProofIssue[];fields:ReturnType<typeof proofFields>}|null>(null);
  const [dismissed,setDismissed] = useState<number[]>([]);
  const expected = useRef(new Map<string,string>());
  const [notice,setNotice] = useState('');
  async function begin() {
    setNotice('');
    setScan(null);
    setDismissed([]);
    const fields = proofFields(resume);
    const result = await request.run<{issues:ProofIssue[]}>('proofread',models.model,()=>{
      if (!fields.length) throw new Error('这份简历还没有可校对的正文。');
      return {fields:fields.map(({id,text})=>({id,text}))};
    });
    if (result === undefined) return;
    expected.current = new Map(fields.map(field=>[field.id,field.original]));
    setScan({fields,issues:result.issues});
  }
  function apply(issue:ProofIssue,index:number) {
    const doc = store.getState().resumes[resume.id];
    const field = scan?.fields.find(item=>item.id === issue.id);
    if (!doc || !field) return;
    try {
      const updated = changeProofField(doc,field,expected.current.get(field.id) ?? field.original,issue);
      store.getState().updateResume(doc.id,updated.next);
      expected.current.set(field.id,updated.replacement);
      setDismissed(previous=>[...previous,index]);
      setNotice('');
    } catch (error) {setNotice(error instanceof Error ? error.message : '建议暂时无法应用。');}
  }
  const visible = (scan?.issues ?? []).map((issue,index)=>({issue,index})).filter(item=>!dismissed.includes(item.index));
  return <Modal title="校对简历" close={close}>
    <p>开始后会发送可见正文，联系方式和隐藏模块不会一并发送。建议可以逐条应用或忽略。</p>
    <ModelPicker models={models} disabled={request.running}/>
    {request.error && <p role="alert" className="resume-ai-error">{request.error}</p>}
    {notice && <p role="alert" className="resume-ai-error">{notice}</p>}
    {scan && !visible.length && <p>{scan.issues.length ? '本次建议已处理完。' : '未发现需要修改的错别字或标点。'}</p>}
    <div className="resume-proof-list">
      {visible.map(({issue,index})=>{
        const field = scan?.fields.find(item=>item.id === issue.id);
        if (!field) return null;
        return <article key={index}>
          <strong>{field.label}</strong>
          <p><mark>{issue.original}</mark> → <span>{issue.replacement || '删去该片段'}</span></p>
          {issue.reason && <small>{issue.reason}</small>}
          <div className="toolbar">
            <button onClick={()=>apply(issue,index)}>应用建议</button>
            <button onClick={()=>setDismissed(previous=>[...previous,index])}>忽略</button>
            <button onClick={()=>{onLocate(field.section);close();}}>定位到模块</button>
          </div>
        </article>;
      })}
    </div>
    <footer>{request.running ? <button onClick={request.cancel}>停止校对</button>
      : <button className="primary" disabled={!models.model} onClick={begin}>{scan ? '重新校对' : '开始校对'}</button>}</footer>
  </Modal>;
}

export function ResumeImportChooser({close,onLocal,onLookup}: {
  close:()=>void; onLocal:()=>void; onLookup:(file:File,result:unknown)=>Promise<void>;
}) {
  const models = useResumeModels('pdf');
  const request = useResumeTask();
  const [file,setFile] = useState<File|null>(null);
  async function recognize() {
    if (!file) return;
    const result = await request.run<unknown>('pdf',models.model,signal=>pdfImages(file,signal));
    if (result === undefined) return;
    try {await onLookup(file,result);}
    catch (error) {request.setError(error instanceof Error ? error.message : '无法识别简历字段。');}
  }
  return <Modal title="导入简历" close={close}>
    <section className="resume-import-option">
      <h3>本地导入</h3>
      <p>支持 JSON、Markdown、纯文本和文字版 PDF。</p>
      <button disabled={request.running} onClick={onLocal}>选择本地文件</button>
    </section>
    <section className="resume-import-option">
      <h3>AI 识别 PDF</h3>
      <p>适用于扫描件或自动拆分模块。开始后，页图会发给所选视觉模型。支持最多 10 页、20 MB，识别后可核对再创建。</p>
      <ModelPicker models={models} disabled={request.running}/>
      <label>选择 PDF 文件<input type="file" accept=".pdf,application/pdf" disabled={request.running}
        onChange={event=>setFile(event.target.files?.[0] ?? null)}/></label>
      {request.error && <p role="alert" className="resume-ai-error">{request.error}</p>}
      <div className="toolbar">
        {request.running ? <><span role="status">正在识别 PDF…</span><button onClick={request.cancel}>停止识别</button></>
          : <button className="primary" disabled={!file || !models.model} onClick={recognize}>开始 AI 识别</button>}
      </div>
    </section>
  </Modal>;
}
