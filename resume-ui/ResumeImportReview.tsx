import {useEffect,useRef,useState} from 'react';
import type {ResumeData} from '@/types/resume';
import {DuplicateChoice,duplicateDefault,MaterialFields,mergeMaterial,ResumeModal,RichField} from './ResumeMaterials';
import {importRowKey,pendingSection,pendingText,withPending,type ImportCandidate,type ImportOutcome} from './resume-import';
import {fromMarkdown,toMarkdown} from './resume-proof';
import {
  fetchMaterials,hasContent,kinds,listKinds,materialFrom,materialKinds,materialMatches,
  isRichField,materialTitle,replaceRows,resumeRows,sameContent,showModule,
  type Content,type Material,type MaterialKind,type ReviewRow,
} from './resume-materials';
import {api,sync} from './sync';

const listHeading = {education:'school',experience:'company',projects:'name',publications:'title'} as const;
type ListKind = keyof typeof listHeading;
type SaveMode = 'resume'|'materials'|'both';
const isList = (kind:MaterialKind):kind is ListKind => listKinds.some(key=>key === kind);

function MaterialComparison({incoming,existing}:{incoming:Material;existing:Material}) {
  const fields = Object.entries(materialKinds[incoming.kind].fields).filter(([key])=>
    (incoming.content[key] ?? '') !== (existing.content[key] ?? ''));
  if (!fields.length) return null;
  return <div className="import-comparison">
    {[{item:incoming,label:'本次导入'},{item:existing,label:'库中素材'}].map(({item,label})=>
      <div key={label}><strong>{label}</strong>
        {fields.map(([key,fieldLabel])=>{
          const text = item.content[key] ?? '';
          return <p key={key}><b>{fieldLabel}</b> {text ? isRichField(item.kind,key) ? toMarkdown(text) : text : '未填写'}</p>;
        })}
      </div>)}
  </div>;
}

export function ResumeImportReview({candidate,close,onSave,onBack,visible,forMaterials,forJob=false}:{
  candidate:ImportCandidate; close:()=>void; onSave:(outcome:ImportOutcome)=>void; onBack:()=>void;
  visible:boolean; forMaterials:boolean; forJob?:boolean;
}) {
  const [doc,setDoc] = useState(candidate.resume);
  const [materials,setMaterials] = useState<Material[]>();
  const [mode,setMode] = useState<SaveMode>(forMaterials ? 'materials' : 'resume');
  const [notes,setNotes] = useState<Record<string,string>>({});
  const [resolutions,setResolutions] = useState<Partial<Record<string,string>>>({});
  const [excluded,setExcluded] = useState<string[]>([]);
  const [busy,setBusy] = useState(false);
  const [error,setError] = useState('');
  const [libraryError,setLibraryError] = useState('');
  const [skipPending,setSkipPending] = useState(false);
  const [opened,setOpened] = useState(()=>new Set(
    candidate.unreadPages?.length || (forMaterials && pendingText(candidate.resume)) ? ['pending'] : [],
  ));
  const scrollBody = useRef<HTMLDivElement>(null);
  const materialIds = useRef(new Map<string,string>());
  const [originalIds] = useState(()=>new Set(listKinds.flatMap(kind=>resumeRows(candidate.resume,kind).map(row=>row.id))));
  const rowsByKind = kinds.map(kind=>({kind,rows:resumeRows(doc,kind)}));
  const wantsMaterials = mode !== 'resume';
  const pending = pendingText(doc);
  const unreadPages = candidate.unreadPages ?? [];
  const pendingCount = pending ? Math.max(1,pending.split(/\n\s*\n|\n(?=\s*(?:[-*+]\s|\d+\.\s))/).length) : 0;
  const counts = rowsByKind.map(({kind,rows})=>({kind,count:rows.filter(row=>hasContent(row.content,kind)).length}));
  const total = counts.reduce((amount,{count})=>amount+count,0);

  async function loadMaterials() {
    setLibraryError('');
    try {setMaterials(await fetchMaterials());setResolutions({});}
    catch (failure) {setLibraryError(failure instanceof Error ? failure.message : '无法读取素材库。');}
  }
  useEffect(()=>{void loadMaterials();},[]);

  const rowKey = (kind:MaterialKind,id:string)=>kind+':'+id;
  function planned(kind:MaterialKind,row:ReviewRow) {
    const key = rowKey(kind,row.id);
    const draft = materialFrom(kind,row.content);
    if (!materialIds.current.has(key)) materialIds.current.set(key,draft.id);
    draft.id = materialIds.current.get(key)!;
    draft.note = notes[key] ?? '';
    const matches = materialMatches(draft,materials ?? []);
    const fallback = duplicateDefault(draft,matches);
    const value = resolutions[key] ?? (fallback === 'skip' && draft.note.trim() ? '' : fallback);
    return {key,draft,matches,value};
  }

  function setRows(kind:MaterialKind,rows:ReviewRow[]) {
    setDoc(current=>({...current,...replaceRows(current,kind,rows),
      menuSections:rows.some(row=>hasContent(row.content,kind)) ? showModule(current.menuSections,kind) : current.menuSections,
    }));
  }

  function changeRow(kind:MaterialKind,rows:ReviewRow[],row:ReviewRow,content:Content) {
    setRows(kind,rows.map(item=>item.id === row.id ? {...item,content} : item));
    setResolutions(current=>({...current,[rowKey(kind,row.id)]:undefined}));
  }
  function toggleSection(id:string) {
    setOpened(current=>{
      const next = new Set(current);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  }
  function revealSection(id:string) {
    setOpened(current=>new Set([...current,id]));
    requestAnimationFrame(()=>{
      const body = scrollBody.current;
      const section = body?.querySelector<HTMLElement>(`[data-import-section="${id}"]`);
      if (body && section) body.scrollTop += section.getBoundingClientRect().top-body.getBoundingClientRect().top-8;
    });
  }

  function moveRow(from:ListKind,to:ListKind,row:ReviewRow) {
    if (from === to) return;
    setDoc(current=>{
      const source = row.content;
      const heading = listHeading[from];
      const prose = source.description || source.details || '';
      const description = from === 'publications' && prose ? fromMarkdown(prose) :
        to === 'publications' && prose ? toMarkdown(prose) : prose;
      const content:Content = {[listHeading[to]]:source[heading] ?? '',
        [to === 'experience' ? 'details' : 'description']:description};
      const remaining = Object.entries(source).filter(([field,value])=>value &&
        ![heading,'details','description'].includes(field));
      const targetFields = materialKinds[to].fields;
      const other: string[] = [];
      for (const [field,value] of remaining) {
        const target = field === 'position' && to === 'projects' ? 'role' :
          field === 'role' && to === 'experience' ? 'position' : field;
        if (Object.hasOwn(targetFields,target) && !content[target]) content[target] = value;
        else other.push(value);
      }
      const fromRows = resumeRows(current,from).filter(item=>item.id !== row.id);
      const toRows = [...resumeRows(current,to),{...row,content}];
      let result = {...current,...replaceRows(current,from,fromRows),...replaceRows(current,to,toRows),
        menuSections:showModule(current.menuSections,to)};
      if (other.length) {
        const desc = document.createElement('p');
        desc.textContent = other.join(' · ');
        result = withPending(result,(result.customData[pendingSection]?.[0]?.description ?? '')+desc.outerHTML);
      }
      return result;
    });
    const before = rowKey(from,row.id), after = rowKey(to,row.id);
    setNotes(current=>({...current,[after]:current[before] ?? ''}));
    setExcluded(current=>current.includes(before) ? [...current,after] : current);
    revealSection(to);
  }

  const plan = wantsMaterials ? rowsByKind.flatMap(({kind,rows})=>rows
    .filter(row=>hasContent(row.content,kind) && !excluded.includes(rowKey(kind,row.id)))
    .map(row=>planned(kind,row))) : [];
  const unresolved = plan.some(item=>!item.value);
  const conflicts = [...new Set(plan.filter(item=>!item.value).map(item=>item.draft.kind))].join(',');
  useEffect(()=>{
    if (conflicts) setOpened(current=>new Set([...current,...conflicts.split(',')]));
  },[conflicts]);
  const replacements = plan.filter(item=>item.value !== 'new' && item.value !== 'skip').map(item=>item.value);
  const repeatedTarget = new Set(replacements).size !== replacements.length;
  const signatures = plan.map(({draft})=>importRowKey(draft.kind,{id:draft.id,content:draft.content}));
  const repeatedContent = new Set(signatures).size !== signatures.length;
  const pendingNeedsDecision = Boolean(unreadPages.length || (mode === 'materials' && pending)) && !skipPending;
  const blocker = mode !== 'materials' && !doc.title.trim() ? '请填写简历名称。' :
    !total && candidate.needsSorting ? '请先根据原文填写至少一条已归类内容。' :
    wantsMaterials && libraryError ? '读取素材库失败，重新读取后可以继续。' :
    wantsMaterials && !materials ? '正在读取素材库，准备查重…' :
    unresolved ? '请选择如何处理相似素材。' :
    repeatedTarget ? '多个条目选择了同一条库中素材，请保留一个更新项。' :
    repeatedContent ? '本次导入还有完全相同的条目。请移除重复条目，或取消其中一条的入库勾选。' :
    mode === 'materials' && !plan.length ? '请至少选择一条已归类素材。' :
    pendingNeedsDecision ? '请先处理待整理内容，或确认跳过。' : '';
  const canSave = !busy && !blocker;
  const added = plan.filter(item=>item.value === 'new').length;
  const updated = replacements.length;
  const reused = plan.filter(item=>item.value === 'skip').length;
  const skipped = (wantsMaterials ? total-plan.length : 0) +
    (skipPending ? unreadPages.length + (mode === 'materials' ? pendingCount : 0) : 0);
  const saveSummary = wantsMaterials
    ? [mode === 'both' ? '创建 1 份简历' : '',`新增 ${added} 条`,`更新 ${updated} 条`,`复用 ${reused} 条`,skipped ? `跳过 ${skipped} 项` : ''].filter(Boolean).join(' · ')
    : '创建 1 份简历';

  async function save() {
    if (!canSave) return;
    setBusy(true);
    setError('');
    const drafts = plan.filter(item=>item.value !== 'skip')
      .map(({draft,matches,value})=>mergeMaterial(draft,matches.find(item=>item.id === value)));
    let next:ResumeData | undefined;
    if (mode !== 'materials') {
      next = {...doc};
      for (const {kind,rows} of rowsByKind) if (isList(kind)) {
        next = {...next,...replaceRows(next,kind,rows.filter(row=>originalIds.has(row.id) || hasContent(row.content,kind)))};
      }
    }
    try {
      const saved = await api('/import',{resume:next,materials:drafts});
      if (saved.document) sync.acceptImport(saved.document);
      const kept = plan.filter(item=>item.value === 'skip').flatMap(({draft,matches})=>
        (matches.find(item=>sameContent(draft,item)) ?? matches[0])?.id ?? []);
      const savedKinds = plan.reduce((values,{draft})=>{
        values.set(draft.kind,(values.get(draft.kind) ?? 0)+1);
        return values;
      },new Map<MaterialKind,number>());
      onSave({
        resumeCreated:!!saved.document, document:saved.document && {id:saved.document.id,revision:saved.document.revision},
        added,updated,reused,skipped,merged:candidate.merged ?? 0,
        materialIds:[...new Set<string>([...saved.materials.map((item:Material)=>item.id),...kept])],
        kind:[...savedKinds].sort(([,left],[,right])=>right-left)[0]?.[0],
      });
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : '无法保存导入结果。');
      if ((failure as {status?:number})?.status === 409) await loadMaterials();
    } finally {setBusy(false);}
  }

  return <ResumeModal title="核对导入内容" close={close} busy={busy} visible={visible} className="resume-import-review">
    <div className="import-review-body" ref={scrollBody}>
    <p>{candidate.needsSorting ? '已保留原文。你可以在下面补填模块，再选择保存方式。' : '核对识别结果，点击模块可展开修改。'}</p>
    <div className="material-fields">
      {mode !== 'materials' && <label>简历名称<input aria-label="导入简历名称" value={doc.title} maxLength={300} disabled={busy}
        onChange={event=>setDoc({...doc,title:event.target.value})}/></label>}
      <label>保存方式<select value={mode} disabled={busy} onChange={event=>setMode(event.target.value as SaveMode)}>
        <option value="resume">创建简历</option>
        <option value="both">创建简历并存入素材库</option>
        {!forJob && <option value="materials">仅存入素材库</option>}
      </select></label>
    </div>
    <div className="import-review-overview" aria-label="导入概览">
      <div><strong>已归类 {total} 条</strong>
        {!!candidate.merged && <span>已合并 {candidate.merged} 条完全相同的内容</span>}
      </div>
      <div className="import-section-links">
        {counts.filter(({count})=>count).map(({kind,count})=><button key={kind} type="button" onClick={()=>revealSection(kind)}>
          {materialKinds[kind].title} {count}
        </button>)}
        {(pending || unreadPages.length > 0) && <button className="import-warning" type="button" onClick={()=>revealSection('pending')}>
          待整理{pendingCount > 0 && ` ${pendingCount} 段`}{unreadPages.length > 0 && ` · 待读 ${unreadPages.length} 页`}
        </button>}
      </div>
    </div>
    {candidate.source && <details className="import-module">
      <summary>查看文件原文</summary><pre className="import-source">{candidate.source}</pre>
    </details>}
    {rowsByKind.map(({kind,rows})=>{
      const present = rows.filter(row=>hasContent(row.content,kind));
      return <details className="import-module" data-import-section={kind} key={kind} open={opened.has(kind)}>
        <summary onClick={event=>{event.preventDefault();toggleSection(kind);}}>
          {materialKinds[kind].title}{present.length > 0 && '（'+present.length+'）'}
        </summary>
        <div className="import-module-body">
          {rows.map(row=>{
            const key = rowKey(kind,row.id);
            const planItem = plan.find(item=>item.key === key);
            const comparison = planItem?.matches.find(item=>item.id === planItem.value) ?? planItem?.matches[0];
            return <section className="material-card import-entry" key={row.id}>
              {isList(kind) && <div className="toolbar import-entry-heading">
                <strong>{materialTitle(kind,row.content)}</strong>
                <label>调整类别<select aria-label="调整条目类别" value={kind} disabled={busy}
                  onChange={event=>moveRow(kind,event.target.value as ListKind,row)}>
                  {listKinds.map(target=><option key={target} value={target}>{materialKinds[target].title}</option>)}
                </select></label>
                <button type="button" disabled={busy} onClick={()=>setRows(kind,rows.filter(item=>item.id !== row.id))}>移除条目</button>
              </div>}
              <MaterialFields kind={kind} content={row.content} disabled={busy} onChange={value=>changeRow(kind,rows,row,value)}/>
              {wantsMaterials && hasContent(row.content,kind) && <>
                <label className="material-check"><input type="checkbox" checked={!excluded.includes(key)} disabled={busy}
                  onChange={event=>setExcluded(event.target.checked ? excluded.filter(item=>item !== key) : [...excluded,key])}/>存入素材库</label>
                {planItem && <>
                  <label>素材备注（可选）<textarea value={notes[key] ?? ''} rows={2} maxLength={4000} disabled={busy}
                    onChange={event=>setNotes({...notes,[key]:event.target.value})}/></label>
                  <DuplicateChoice kind={kind} matches={planItem.matches} value={planItem.value} disabled={busy}
                    onChange={value=>setResolutions({...resolutions,[key]:value})}/>
                  {comparison && <MaterialComparison incoming={planItem.draft} existing={comparison}/>}
                </>}
              </>}
            </section>;
          })}
          {isList(kind) && <button type="button" disabled={busy} onClick={()=>setRows(kind,[...rows,{id:crypto.randomUUID(),content:{}}])}>
            新增{materialKinds[kind].title}
          </button>}
        </div>
      </details>;
    })}
    {(pending || pendingText(candidate.resume) || unreadPages.length > 0) && <details className="import-module" data-import-section="pending" open={opened.has('pending')}>
      <summary onClick={event=>{event.preventDefault();toggleSection('pending');}}>待整理{pendingCount > 0 && `（${pendingCount} 段）`}</summary>
      <div className="import-module-body">
        {unreadPages.length > 0 && <p className="import-warning">第 {unreadPages.join('、')} 页没有参与完整识别。可返回上一步进行视觉识别。</p>}
        {!!pending && <p>{mode === 'materials'
          ? '可把原文复制到对应类别，再从下方移除已处理的段落。'
          : '以下原文将保留在简历的「待整理」模块中，该模块默认隐藏。'}</p>}
        <RichField label="待整理原文" value={doc.customData[pendingSection]?.[0]?.description ?? ''}
          disabled={busy} onChange={value=>{setSkipPending(false);setDoc(current=>withPending(current,value));}}/>
        {Boolean(unreadPages.length || (mode === 'materials' && pending)) && <label className="material-check">
          <input type="checkbox" checked={skipPending} disabled={busy} onChange={event=>setSkipPending(event.target.checked)}/>
          确认跳过{unreadPages.length > 0 ? '未读页及剩余待整理内容' : '剩余待整理内容'}
        </label>}
      </div>
    </details>}
    {wantsMaterials && libraryError && <div role="alert">{libraryError} <button onClick={()=>void loadMaterials()}>重新读取素材</button></div>}
    </div>
    <footer className="import-review-footer">
      <div className="import-save-status">
        {error && <p role="alert" className="resume-ai-error">{error} 本次核对内容已保留。</p>}
        <p role="status">{busy ? `正在保存：${saveSummary}` : blocker || saveSummary}</p>
        {pendingNeedsDecision && !busy && <button type="button" onClick={()=>revealSection('pending')}>查看待整理</button>}
      </div>
      <div className="toolbar">
        <button type="button" disabled={busy} onClick={onBack}>上一步</button>
        <button type="button" disabled={busy} onClick={close}>取消</button>
        <button type="button" className="primary" disabled={!canSave} onClick={()=>void save()}>{busy ? '正在保存…' : '确认导入'}</button>
      </div>
    </footer>
  </ResumeModal>;
}
