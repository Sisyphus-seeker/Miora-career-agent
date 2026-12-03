import {useEffect,useMemo,useRef,useState,type ReactNode} from 'react';
import {ChevronRight,X} from 'lucide-react';
import type {ResumeData} from '@/types/resume';
import {fromMarkdown,toMarkdown} from './resume-proof';
import {
  activeMaterialReferences,checkMaterialSelection,fetchMaterials,hasContent,isRichField,materialFrom,materialKinds,materialMatches,materialPatch,
  materialContentKey,materialPreview,materialSourceFingerprint,materialTitle,resumeRows,sameContent,saveMaterial,
  type Content,type Material,type MaterialKind,type ReviewRow,
} from './resume-materials';
import {store} from './sync';

export function ResumeModal({title,close,busy=false,visible=true,className='',children}:{
  title:string; close:()=>void; busy?:boolean; visible?:boolean; className?:string; children:ReactNode;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(()=>{if (visible) dialog.current?.showModal(); else dialog.current?.close();},[visible]);
  return <dialog ref={dialog} className={'resume-dialog resume-ai-dialog resume-material-dialog '+className}
    aria-label={title} onCancel={event=>{event.preventDefault();if (!busy) close();}}>
    <div className="dialog-heading"><h2>{title}</h2>
      <button className="icon-btn" aria-label="关闭" disabled={busy} onClick={close}><X size={19}/></button>
    </div>
    {children}
  </dialog>;
}

export function RichField({label,value,onChange,disabled}:{
  label:string; value:string; onChange:(value:string)=>void; disabled?:boolean;
}) {
  const [text,setText] = useState(()=>toMarkdown(value));
  const emitted = useRef(value);
  useEffect(()=>{
    if (emitted.current === value) return;
    emitted.current = value;
    setText(toMarkdown(value));
  },[value]);
  return <label className="material-field-wide">{label}
    <textarea rows={3} value={text} disabled={disabled} onChange={event=>{
      const next = event.target.value;
      setText(next);
      emitted.current = next.trim() ? fromMarkdown(next) : '';
      onChange(emitted.current);
    }}/>
  </label>;
}

export const publicationStatuses = {published:'已发表',accepted:'已录用',preprint:'预印本',submitted:'已投稿'};

export function MaterialFields({kind,content,onChange,disabled}:{
  kind:MaterialKind; content:Content; onChange:(value:Content)=>void; disabled?:boolean;
}) {
  return <div className="material-fields">
    {Object.entries(materialKinds[kind].fields).map(([field,label])=>{
      const change = (value:string)=>onChange({...content,[field]:value});
      const value = content[field] ?? '';
      if (isRichField(kind,field)) return <RichField key={field} label={label} value={value} onChange={change} disabled={disabled}/>;
      if (field === 'description') return <label className="material-field-wide" key={field}>{label}
        <textarea rows={3} value={value} disabled={disabled} onChange={event=>change(event.target.value)}/>
      </label>;
      if (field === 'status') return <label key={field}>{label}
        <select value={value} disabled={disabled} onChange={event=>change(event.target.value)}>
          <option value="">未填写</option>
          {Object.entries(publicationStatuses).map(([key,status])=><option key={key} value={key}>{status}</option>)}
        </select>
      </label>;
      return <label key={field}>{label}<input value={value} maxLength={4000} disabled={disabled}
        onChange={event=>change(event.target.value)}/></label>;
    })}
  </div>;
}

export function duplicateDefault(draft:Material,matches:Material[]) {
  if (!matches.length) return 'new';
  return matches.some(item=>sameContent(draft,item)) ? 'skip' : '';
}

export function DuplicateChoice({kind,matches,value,onChange,disabled}:{
  kind:MaterialKind; matches:Material[]; value:string; onChange:(value:string)=>void; disabled?:boolean;
}) {
  if (!matches.length) return null;
  return <label>相似素材
    <select value={value} disabled={disabled} onChange={event=>onChange(event.target.value)}>
      <option value="" disabled>请选择处理方式</option>
      <option value="skip">保留已有素材</option>
      {matches.map(item=><option key={item.id} value={item.id}>
        更新「{item.label || materialTitle(item.kind,item.content)}」{item.content.date ? ' · '+item.content.date : ''}
      </option>)}
      {kind !== 'basic' && <option value="new">另存为新素材</option>}
    </select>
  </label>;
}

export function mergeMaterial(draft:Material,existing?:Material): Material {
  if (!existing) return draft;
  const content = draft.kind === 'basic'
    ? {...existing.content,...Object.fromEntries(Object.entries(draft.content).filter(([,value])=>value.trim()))}
    : draft.content;
  return {...draft,content,id:existing.id,revision:existing.revision,
    note:draft.note || existing.note,label:draft.label || existing.label};
}

export function MaterialCard({item,children,onOpen}: {item:Material; children?:ReactNode; onOpen?:()=>void}) {
  const date = item.content.date || [item.content.startDate,item.content.endDate].filter(Boolean).join(' – ');
  const preview = materialPreview(item.kind,item.content,onOpen ? ['date','startDate','endDate',...(item.kind === 'basic' ? ['name'] : [])] : []);
  const description = <>
    <strong>{item.label || materialTitle(item.kind,item.content)}</strong>
    {onOpen && date && <span className="material-date">{date}</span>}
    {preview && <span className="material-preview">{preview}</span>}
    {item.note && <span className="material-note"><b>备注</b> {item.note}</span>}
  </>;
  return <article className="material-card">
    {onOpen ? <button className="material-card-open" onClick={onOpen} type="button">
      <span>{description}</span><ChevronRight size={17} aria-hidden="true"/>
    </button> : <><div>{description}</div><div className="toolbar">{children}</div></>}
  </article>;
}

export function useMaterialCollection() {
  const performing = useRef(false);
  const [items,setItems] = useState<Material[]>();
  const [busy,setBusy] = useState(false);
  const [error,setError] = useState('');
  const [notice,setNotice] = useState('');

  async function load() {
    setError('');
    try {setItems(await fetchMaterials());}
    catch (failure) {setError(failure instanceof Error ? failure.message : '无法读取素材库。');}
  }
  useEffect(()=>{void load();},[]);

  function clearFeedback() {
    setNotice('');
    setError('');
  }
  async function perform(action:()=>Promise<void>) {
    if (performing.current) return;
    performing.current = true;
    setError('');
    setNotice('');
    setBusy(true);
    try {await action();}
    catch (failure) {setError(failure instanceof Error ? failure.message : '素材操作失败。');}
    finally {performing.current = false;setBusy(false);}
  }
  async function write(material:Material) {
    const saved = await saveMaterial(material);
    setItems(current=>{
      const remaining = (current ?? []).filter(item=>item.id !== saved.id);
      return saved.deleted ? remaining : [saved,...remaining];
    });
    return saved;
  }
  return {items,busy,error,notice,setNotice,clearFeedback,load,perform,write};
}

export function filterMaterials(items:Material[],kind:MaterialKind,search:string) {
  const term = search.trim().toLowerCase();
  return items.filter(item=>item.kind === kind && (!term || [item.label,item.note,
    materialTitle(item.kind,item.content),materialPreview(item.kind,item.content)].join(' ').toLowerCase().includes(term)));
}

export function useMaterialProgress(resume:ResumeData,kind:MaterialKind|undefined,items:Material[]|undefined) {
  const rows = useMemo(()=>kind ? resumeRows(resume,kind).filter(row=>hasContent(row.content,kind)) : [],[resume,kind]);
  const saved = useMemo(()=>{
    const content = new Set<string>();
    const links = new Map<string,Set<string>>();
    for (const item of items ?? []) {
      if (item.kind !== kind) continue;
      content.add(materialContentKey(item));
      for (const source of item.sources ?? []) {
        if (source.resumeId !== resume.id) continue;
        const fingerprints = links.get(source.rowId) ?? new Set<string>();
        fingerprints.add(source.fingerprint);
        links.set(source.rowId,fingerprints);
      }
    }
    return {content,links};
  },[items,kind,resume.id]);
  const comparable = useMemo(()=>kind ? rows.map(row=>({
    row, refKey:kind+':'+row.id, key:materialContentKey({kind,content:row.content}),
  })) : [],[rows,kind]);
  const [fingerprints,setFingerprints] = useState(new Map<string,{key:string; fingerprint:string}>());
  const missing = useMemo(()=>comparable.filter(({row,key,refKey})=>
    !saved.content.has(key) && saved.links.has(row.id) && fingerprints.get(refKey)?.key !== key,
  ),[comparable,saved,fingerprints]);
  useEffect(()=>{
    if (!missing.length) return;
    let active = true;
    void Promise.all(missing.map(async ({key,refKey})=>
      [refKey,{key,fingerprint:await materialSourceFingerprint(key)}] as const,
    )).then(results=>{
      if (active) setFingerprints(current=>new Map([...current,...results]));
    });
    return ()=>{active = false;};
  },[missing]);
  const pending = comparable.flatMap(({row,key,refKey})=>{
    const match = fingerprints.get(refKey);
    if (saved.content.has(key) || (match?.key === key && saved.links.get(row.id)?.has(match.fingerprint))) return [];
    return [row];
  });
  async function recordSource(row:ReviewRow,material:Material) {
    if (typeof row.id !== 'string' || !row.id || row.id.length > 200) return material;
    const key = materialContentKey({kind:material.kind,content:row.content});
    const refKey = material.kind+':'+row.id;
    const known = fingerprints.get(refKey);
    const fingerprint = known?.key === key ? known.fingerprint : await materialSourceFingerprint(key);
    setFingerprints(current=>new Map(current).set(refKey,{key,fingerprint}));
    const sources = (material.sources ?? []).filter(source=>source.resumeId !== resume.id || source.rowId !== row.id);
    return {...material,sources:[...sources,{resumeId:resume.id,rowId:row.id,fingerprint}]};
  }
  return {total:rows.length,pending,checking:missing.length > 0,recordSource};
}

export function MaterialEditor({initial,items,busy,onCancel,onSave,submitLabel='保存素材'}:{
  initial:Material; items:Material[]; busy:boolean; onCancel:()=>void;
  onSave:(material:Material,reuse:boolean)=>void; submitLabel?:string;
}) {
  const [draft,setDraft] = useState(initial);
  const [duplicate,setDuplicate] = useState<string>();
  const matching = draft.revision ? [] : materialMatches(draft,items);
  const fallback = duplicateDefault(draft,matching);
  const resolution = duplicate ?? (fallback === 'skip' && draft.note.trim() ? '' : fallback);
  const canSave = !busy && !!resolution && hasContent(draft.content,draft.kind);
  return <form className="material-editor" onSubmit={event=>{
    event.preventDefault();
    if (!canSave) return;
    if (resolution === 'skip') {
      onSave(matching.find(item=>sameContent(draft,item)) ?? matching[0],true);
    } else onSave(mergeMaterial(draft,matching.find(item=>item.id === resolution)),false);
  }}>
    <MaterialFields kind={draft.kind} content={draft.content} disabled={busy}
      onChange={content=>{setDraft({...draft,content});setDuplicate(undefined);}}/>
    <label>素材名称（可选）<input value={draft.label} disabled={busy} maxLength={300}
      placeholder={materialTitle(draft.kind,draft.content)} onChange={event=>setDraft({...draft,label:event.target.value})}/></label>
    <label>备注（可选）<textarea value={draft.note} disabled={busy} rows={3} maxLength={4000}
      placeholder="例如适用岗位、需要核实的数据、面试时要补充的细节"
      onChange={event=>setDraft({...draft,note:event.target.value})}/></label>
    <DuplicateChoice kind={draft.kind} matches={matching} value={resolution} onChange={setDuplicate} disabled={busy}/>
    <footer><button type="button" disabled={busy} onClick={onCancel}>取消</button>
      <button className="primary" type="submit" disabled={!canSave}>{busy ? '正在保存…' : submitLabel}</button></footer>
  </form>;
}

export type MaterialPanel = {mode:'pick'|'save'; kind:MaterialKind};

export function ResumeMaterialDialog({panel,resume,close,collection,progress}:{
  panel:MaterialPanel; resume:ResumeData; close:()=>void;
  collection:ReturnType<typeof useMaterialCollection>; progress:ReturnType<typeof useMaterialProgress>;
}) {
  const {mode,kind} = panel;
  const {items,busy,error,notice,setNotice,clearFeedback,load,perform,write} = collection;
  const [draft,setDraft] = useState<{material:Material; source?:ReviewRow}>();
  const [selected,setSelected] = useState<string[]>([]);
  const [search,setSearch] = useState('');
  const visible = filterMaterials(items ?? [],kind,search);
  const {pending,total,checking,recordSource} = progress;
  const title = (mode === 'pick' ? '从素材库选 · ' : '存为素材 · ')+materialKinds[kind].title;

  useEffect(()=>{
    if (mode === 'save' && items && total > 0 && !pending.length && !checking && !busy && !draft) close();
  },[mode,items,total,pending.length,checking,busy,draft,close]);

  function edit(material:Material,source?:ReviewRow) {
    clearFeedback();
    setDraft({material,source});
  }

  async function apply(chosen:Material[]) {
    if (!resume || !chosen.length) return false;
    const latest = await fetchMaterials();
    try {checkMaterialSelection(chosen,latest);}
    catch (failure) {
      setSelected([]);
      await load();
      throw failure;
    }
    const current = store.getState().resumes[resume.id];
    if (!current) return false;
    const patch = materialPatch(current,kind,chosen);
    if (kind === 'basic' && patch.basic && Object.entries(chosen[0].content).some(([field,value])=>{
      const old = current.basic[field as keyof typeof current.basic];
      return typeof old === 'string' && old.trim() && value.trim() && old !== value;
    }) && !confirm('部分基本信息已有内容。要用素材库中的值覆盖这些字段吗？')) return false;
    if (kind === 'selfEvaluation' && current.selfEvaluationContent &&
      current.selfEvaluationContent !== patch.selfEvaluationContent &&
      !confirm('当前简历已有个人简介。要换成选中的版本吗？')) return false;
    store.getState().updateResume(current.id,patch);
    return true;
  }

  async function save(material:Material,reuse:boolean) {
    await perform(async()=>{
      const payload = draft?.source ? await recordSource(draft.source,material) : material;
      const saved = reuse && payload === material ? material : await write(payload);
      setDraft(undefined);
      if (mode === 'pick') {
        setNotice('素材已保存，尚未加入简历。');
        if (await apply([saved])) close();
      } else setNotice(reuse ? '已使用素材库中已有的条目。' : '素材已保存。');
    });
  }

  return <ResumeModal title={title} close={close} busy={busy}>
    {error && <p role="alert" className="resume-ai-error">{error}</p>}
    {notice && <p role="status">{notice}</p>}
    {!items && (error ? <button onClick={()=>void load()}>重新读取素材</button> : <p>正在读取素材库…</p>)}
    {items && (draft ? <MaterialEditor initial={draft.material} items={items} busy={busy}
      onCancel={()=>{clearFeedback();setDraft(undefined);}} onSave={save}
      submitLabel={mode === 'pick' ? '保存并加入简历' : '保存素材'}/> : <>
      {mode === 'pick' && <div className="material-list-actions">
        <label>查找素材<input type="search" value={search} onChange={event=>setSearch(event.target.value)}/></label>
        <button disabled={busy || kind === 'basic' && items.some(item=>item.kind === 'basic')}
          onClick={()=>edit(materialFrom(kind,{}))}>新增素材并加入简历</button>
      </div>}
      {mode === 'save' && <p>{checking ? '正在核对已存素材…' : pending.length ? `剩余 ${pending.length} 条待存素材` : null}</p>}
      <div className="material-cards">
        {mode === 'save' ? !total ? <p>先在简历中填写这个模块的内容。</p> : checking ? null : pending.map(row=>
          <MaterialCard key={row.id} item={{id:row.id,kind,content:row.content,label:'',note:'',revision:0}}>
            <button onClick={()=>edit(materialFrom(kind,row.content),row)}>存为素材</button>
          </MaterialCard>)
        : visible.length ? visible.map(item=><MaterialCard key={item.id} item={item}>
          <label className="material-check">
            <input type={kind === 'basic' || kind === 'selfEvaluation' ? 'radio' : 'checkbox'}
              name="material-selection" checked={selected.includes(item.id)} onChange={event=>{
                if (!event.target.checked) setSelected(selected.filter(id=>id !== item.id));
                else setSelected(kind === 'basic' || kind === 'selfEvaluation' ? [item.id] : [...selected,item.id]);
              }}/><span>选择 {item.label || materialTitle(kind,item.content)}</span>
          </label>
        </MaterialCard>) : <p>{search ? '没有匹配的素材。' : '这个类别还没有素材。'}</p>}
      </div>
      {mode === 'pick' && <footer><button className="primary" disabled={busy || !selected.length} onClick={()=>void perform(async()=>{
        if (await apply(selected.flatMap(id=>items.find(item=>item.id === id) ?? []))) close();
      })}>{busy ? '正在核对素材…' : '加入简历'+(selected.length > 0 ? '（'+selected.length+'）' : '')}</button></footer>}
    </>)}
  </ResumeModal>;
}

export function ResumeMaterialSources({resume,kind,collection,close}:{
  resume:ResumeData; kind:MaterialKind; collection:ReturnType<typeof useMaterialCollection>; close:()=>void;
}) {
  useEffect(()=>{void collection.load();},[]);
  const references = activeMaterialReferences(resume,kind);
  const rows = resumeRows(resume,kind);
  const labels:Record<string,string> = materialKinds[kind].fields;
  const display = (field:string,value:string)=>isRichField(kind,field) ? toMarkdown(value) : value;
  return <ResumeModal title={'素材来源 · '+materialKinds[kind].title} close={close}>
    <p>这里保留加入简历时使用的素材内容。后续编辑简历不会改写原素材，内部备注也不会加入正文。</p>
    {collection.error && <p role="alert">{collection.error}<button onClick={()=>void collection.load()}>重新读取素材</button></p>}
    {!collection.items && !collection.error && <p role="status">正在核对素材来源…</p>}
    <div className="material-cards">
      {references.map((ref,index)=>{
        const source = collection.items?.find(item=>item.id === ref.materialId);
        const target = rows.find(row=>row.id === ref.targetId)!;
        const edited = Object.entries(ref.content).some(([field,value])=>target.content[field] !== value);
        return <article className="material-card" key={index}>
          <div><h3>{materialTitle(kind,ref.content)}</h3>
            {collection.items && <p>{!source ? '原素材已删除，以下保留使用时的内容。'
              : source.revision !== ref.materialRevision ? '原素材已有更新，当前简历不会自动替换。' : '原素材未更新。'}</p>}
            {edited && <p>当前简历内容已编辑或合并，可与使用时的素材对照。</p>}
            <div className="resume-polish-panes">
              <section><h4>使用时的素材</h4><pre>{Object.entries(ref.content).map(([field,value])=>
                labels[field]+': '+display(field,value)).join('\n\n')}</pre></section>
              <section><h4>当前简历内容</h4><pre>{Object.keys(ref.content).map(field=>
                labels[field]+': '+display(field,target.content[field] ?? '')).join('\n\n')}</pre></section>
            </div>
          </div>
        </article>;
      })}
      {!references.length && <p>当前模块尚无素材来源记录；之前手动填写的内容仍可正常编辑。</p>}
    </div>
  </ResumeModal>;
}
