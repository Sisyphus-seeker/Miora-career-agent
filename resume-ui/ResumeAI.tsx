import {useEffect, useRef, useState, type ReactNode} from 'react';
import {Sparkles, X} from 'lucide-react';
import type {ResumeData} from '@/types/resume';
import {importSource, pdfImages, useResumeModels, useResumeTask, type ImportSource} from './resume-ai';
import {importJson,importRecognized,importTextOnly,type ImportCandidate} from './resume-import';
import {changeProofField, fromMarkdown, proofFields, toMarkdown, type ProofIssue} from './resume-proof';
import {store} from './sync';

function Modal({title,close,children,visible=true}: {title:string; close:()=>void; children:ReactNode; visible?:boolean}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(()=>{if (visible) dialog.current?.showModal(); else dialog.current?.close();},[visible]);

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
      onChange={event=>{setRequirements(event.target.value);setCompleted(false);}}/></label>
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

export function ResumeImportChooser({close,onCandidate,visible,forMaterials,hasDraft,onContinue}: {
  close:()=>void; onCandidate:(candidate:ImportCandidate)=>void; visible:boolean; forMaterials:boolean;
  hasDraft:boolean; onContinue:()=>void;
}) {
  const models = useResumeModels('pdf');
  const request = useResumeTask();
  const [file,setFile] = useState<File|null>(null);
  const [cached,setCached] = useState<ImportSource>();
  const [visual,setVisual] = useState(false);
  const [scanPages,setScanPages] = useState<number[]>([]);
  const [phase,setPhase] = useState('');
  const [status,setStatus] = useState('');
  const [draftFile,setDraftFile] = useState<File>();
  const operation = useRef<AbortController>();
  useEffect(()=>()=>operation.current?.abort(),[]);
  const json = !!file && /\.json$/i.test(file.name);
  const pdf = !!file && /\.pdf$/i.test(file.name);
  const busy = !!phase;

  async function recognize(textOnly = false, allowScans = false) {
    if (!file || operation.current) return;
    const controller = new AbortController();
    const signal = controller.signal;
    operation.current = controller;
    request.setError('');
    setStatus('');
    setPhase('正在读取文件…');
    try {
      let candidate:ImportCandidate;
      if (json) {
        candidate = await importJson(file);
      } else {
        const forceVisual = pdf && visual && !textOnly;
        const source = !forceVisual ? cached ?? await importSource(file,signal,(page,total)=>
          setPhase(`正在读取 PDF 第 ${page}/${total} 页…`)) : cached;
        signal.throwIfAborted();
        if (source) setCached(source);
        const unread = (source?.pages ?? []).flatMap((text,index)=>text.replace(/\s/g,'').length < 15 ? [index+1] : []);
        setScanPages(unread);
        if (textOnly) {
          if (!source?.text) throw new Error('这份文件没有可读取的正文。扫描 PDF 可以使用视觉识别。');
          candidate = await importTextOnly(file,source.text,unread);
        } else {
          if (!forceVisual && unread.length && !allowScans) return;
          if (!forceVisual && !unread.length && !source?.text) throw new Error('文件没有可读取的正文。');
          const visualPages = forceVisual ? undefined : unread;
          setPhase(forceVisual || unread.length ? '正在准备 PDF 页图…' : '正在识别简历内容…');
          const result = forceVisual || unread.length
            ? await request.run<unknown>('pdf',models.model,async requestSignal=>{
              const images = await pdfImages(file,requestSignal,visualPages,(page,total)=>
                setPhase(`正在准备 PDF 页图 ${page}/${total}…`));
              setPhase('正在识别简历内容…');
              if (forceVisual) return images;
              const text = (source?.pages ?? []).flatMap((value,index)=>!unread.includes(index+1)
                ? [`第 ${index+1} 页\n${value}`] : []).join('\n\n');
              return {...images,imagePages:unread,text};
            })
            : await request.run<unknown>('import_text',models.model,()=>({text:source!.text}));
          if (result === undefined) return;
          signal.throwIfAborted();
          setPhase('正在整理识别结果…');
          candidate = await importRecognized(file,result,forceVisual ? undefined : source?.text);
        }
      }
      signal.throwIfAborted();
      setDraftFile(file);
      onCandidate(candidate);
    } catch (error) {
      if (!signal.aborted) request.setError(error instanceof Error ? error.message : '无法读取简历。');
    } finally {
      operation.current = undefined;
      setPhase('');
    }
  }
  function cancelRecognition() {
    operation.current?.abort();
    request.cancel();
    setStatus('已停止识别，文件仍可重试。');
  }
  const needsVisualConfirmation = !visual && scanPages.length > 0;
  return <Modal title={forMaterials ? '导入素材' : '导入简历'} close={()=>{if (!busy) close();}} visible={visible}>
    <div className="resume-import-option">
      <label>选择简历文件<input type="file" accept=".json,.md,.markdown,.txt,.pdf" disabled={busy}
        onChange={event=>{setFile(event.target.files?.[0] ?? null);setCached(undefined);setScanPages([]);setVisual(false);setStatus('');request.setError('');}}/></label>
      {!json && <>
        <p>支持 PDF、Markdown、TXT 和简历 JSON。开始识别后，简历正文或扫描页图将发送给所选模型。</p>
        <ModelPicker models={models} disabled={busy}/>
        {pdf && <label className="material-check"><input type="checkbox" checked={visual} disabled={busy}
          onChange={event=>{setVisual(event.target.checked);request.setError('');}}/>对全部页面使用视觉识别（最多 10 页）</label>}
      </>}
      {needsVisualConfirmation && <p className="import-warning" role="status">
        第 {scanPages.join('、')} 页没有足够的可读文字。{scanPages.length > 10
          ? '每次最多视觉识别 10 页，请先拆分文件。'
          : '可以识别这些页的图片，并与其余页的文字合并。'}
      </p>}
      {request.error && <p role="alert" className="resume-ai-error">{request.error}</p>}
      {status && !busy && <p role="status">{status}</p>}
    </div>
    <footer>
      {busy ? <><span role="status">{phase}</span><button onClick={cancelRecognition} disabled={operation.current?.signal.aborted}>停止识别</button></>
        : <>
          {hasDraft && file === draftFile && <button onClick={onContinue}>继续核对</button>}
          {!json && <button disabled={!file || busy} onClick={()=>void recognize(true)}>仅保留原文</button>}
          <button className="primary" disabled={!file || !json && !models.model || needsVisualConfirmation && scanPages.length > 10}
            onClick={()=>void recognize(false,needsVisualConfirmation)}>
            {json ? '读取简历字段' : needsVisualConfirmation ? `视觉识别 ${scanPages.length} 页并继续` : '识别并填入字段'}
          </button>
        </>}
    </footer>
  </Modal>;
}
