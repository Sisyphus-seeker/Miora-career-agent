import {useEffect,useRef,useState} from 'react';
import {ArrowLeft,Plus,Upload} from 'lucide-react';
import {filterMaterials,MaterialCard,MaterialEditor,publicationStatuses,useMaterialCollection} from './ResumeMaterials';
import {isRichField,kinds,materialFrom,materialKinds,materialTitle,type Material,type MaterialKind} from './resume-materials';
import {fromMarkdown,toMarkdown} from './resume-proof';

const nameOf = (item:Material)=>item.label || materialTitle(item.kind,item.content);

function MaterialDetails({item,onList,onEdit,onDelete,busy}:{
  item:Material; onList:()=>void; onEdit:()=>void; onDelete:()=>void; busy:boolean;
}) {
  const fields = Object.entries(materialKinds[item.kind].fields).flatMap(([field,label])=>{
    const value = item.content[field];
    if (!value?.trim()) return [];
    const rich = isRichField(item.kind,field);
    const text = field === 'status' ? publicationStatuses[value as keyof typeof publicationStatuses] ?? value : value;
    return [{field,label,text,rich}];
  });
  return <article className="material-detail">
    <div className="material-content-heading">
      <h3>{nameOf(item)}</h3>
      <div className="toolbar">
        <button type="button" onClick={onList} disabled={busy}>返回分类列表</button>
        <button type="button" onClick={onEdit} disabled={busy}>编辑素材</button>
        <button type="button" onClick={onDelete} disabled={busy}>{busy ? '正在删除…' : '删除素材'}</button>
      </div>
    </div>
    <dl className="material-detail-fields">
      {fields.map(({field,label,text,rich})=><div key={field}>
        <dt>{label}</dt>
        {rich ? <dd className="material-prose" dangerouslySetInnerHTML={{__html:fromMarkdown(toMarkdown(text))}}/> : <dd>{text}</dd>}
      </div>)}
      <div><dt>备注</dt><dd>{item.note || '暂无备注'}</dd></div>
    </dl>
  </article>;
}

export function ResumeMaterialsPage({onBack,onImport,initialKind,importedIds,onShowAll}:{
  onBack:()=>void; onImport:()=>void; initialKind?:MaterialKind; importedIds?:string[]; onShowAll:()=>void;
}) {
  const {items,busy,error,notice,setNotice,clearFeedback,load,perform,write} = useMaterialCollection();
  const [kind,setKind] = useState<MaterialKind>(initialKind ?? 'basic');
  const [search,setSearch] = useState('');
  const [detailId,setDetailId] = useState<string>();
  const [draft,setDraft] = useState<Material>();
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(()=>{heading.current?.focus();},[]);

  const detail = items?.find(item=>item.id === detailId && item.kind === kind);
  const category = materialKinds[kind].title;
  const displayed = items?.filter(item=>!importedIds || importedIds.includes(item.id));
  const count = displayed?.filter(item=>item.kind === kind).length;
  const visible = filterMaterials(displayed ?? [],kind,search);
  const personalInfo = kind === 'basic' ? items?.find(item=>item.kind === 'basic') : undefined;

  function selectCategory(next:MaterialKind) {
    if (next === kind) return;
    clearFeedback();
    setKind(next);
    setSearch('');
    setDetailId(undefined);
  }
  function showDetail(id?:string) {
    clearFeedback();
    setDetailId(id);
  }
  function edit(item:Material) {
    clearFeedback();
    setDraft(item);
  }
  async function save(material:Material,reuse:boolean) {
    await perform(async()=>{
      const saved = reuse ? material : await write(material);
      setDraft(undefined);
      setDetailId(saved.id);
      setSearch('');
      setNotice(reuse ? '已保留素材库中已有的条目。' : '素材已保存。');
    });
  }
  function remove(item:Material) {
    if (!confirm('删除「'+nameOf(item)+'」素材？')) return;
    void perform(async()=>{
      await write({...item,deleted:true});
      setDetailId(undefined);
      setNotice('素材已删除。');
    });
  }
  function goBack() {
    if (!draft || confirm('返回简历列表会丢弃当前编辑。继续返回吗？')) onBack();
  }

  return <section className="materials-page" aria-labelledby="materials-heading">
    <header className="materials-page-heading">
      <button type="button" onClick={goBack} disabled={busy}><ArrowLeft size={17}/>返回简历列表</button>
      <h1 id="materials-heading" ref={heading} tabIndex={-1}>个人简历素材库</h1>
      <button className="materials-import" type="button" onClick={onImport} disabled={busy || !!draft}>
        <Upload size={17}/>导入素材
      </button>
    </header>
    <div className="materials-page-layout">
      <nav className="materials-categories" aria-label="素材类别">
        {kinds.map(key=><button type="button" key={key} aria-pressed={key === kind}
          disabled={busy || (!!draft && key !== kind)} onClick={()=>selectCategory(key)}>
          {materialKinds[key].title}
        </button>)}
      </nav>
      <label className="materials-category-picker">素材类别
        <select value={kind} disabled={busy || !!draft} onChange={event=>selectCategory(event.target.value as MaterialKind)}>
          {kinds.map(key=><option key={key} value={key}>{materialKinds[key].title}</option>)}
        </select>
      </label>
      <section className="materials-content" aria-labelledby="material-kind-heading">
        <div className="material-content-heading">
          <div>
            <h2 id="material-kind-heading">{category}</h2>
            {count !== undefined && <p>{count} 条素材</p>}
          </div>
          {!draft && !detail && (personalInfo
            ? <button className="primary" type="button" onClick={()=>edit(personalInfo)}>编辑基本信息</button>
            : <button className="primary" type="button" disabled={busy || !items}
              onClick={()=>edit(materialFrom(kind,{}))}><Plus size={17}/>新增素材</button>)}
        </div>
        {importedIds && <div className="materials-import-filter">
          <span>正在查看本次导入</span><button type="button" onClick={onShowAll}>查看全部素材</button>
        </div>}
        {error && <p className="materials-feedback" role="alert">{error}</p>}
        {notice && <p className="materials-feedback" role="status">{notice}</p>}
        {!items ? error ? <button onClick={()=>void load()}>重新读取素材</button> : <p role="status">正在读取素材库…</p> :
          draft ? <div className="material-detail">
            <h3>{draft.revision ? '编辑素材' : '新增素材'}</h3>
            <MaterialEditor initial={draft} items={items} busy={busy} onSave={save}
              onCancel={()=>{clearFeedback();setDraft(undefined);}}/>
          </div> : detail ? <MaterialDetails item={detail} busy={busy}
            onList={()=>showDetail()} onEdit={()=>edit(detail)} onDelete={()=>remove(detail)}/> : <>
            <label className="materials-search">搜索素材
              <input type="search" placeholder="按名称、内容或备注搜索" value={search} onChange={event=>setSearch(event.target.value)}/>
            </label>
            <div className="material-cards">
              {visible.map(item=><MaterialCard key={item.id} item={item} onOpen={()=>showDetail(item.id)}/>)}
              {!visible.length && <p className="materials-empty">
                {search.trim() ? '没有匹配的素材。' : importedIds ? '本次导入没有此类别的素材。' : '这个类别还没有素材。'}
              </p>}
            </div>
          </>}
      </section>
    </div>
  </section>;
}
