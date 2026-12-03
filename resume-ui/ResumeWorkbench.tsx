import {useEffect, useMemo, useRef, useState, useSyncExternalStore, type MouseEvent} from 'react';
import {Edit3, Eye, GripVertical, Settings2} from 'lucide-react';
import {Panel, PanelGroup, PanelResizeHandle, type ImperativePanelHandle} from 'react-resizable-panels';
import {EditPanel} from '@/components/editor/EditPanel';
import ResumeTemplate from '@/components/templates';
import {DEFAULT_TEMPLATES} from '@/config';
import {A4_HEIGHT_PX, getPageContentHeight, RESUME_LAYOUT_CSS} from '@/utils/resumeLayout';
import {preloadFontFamily, normalizeFontFamily} from '@/utils/fonts';
import {useAutoOnePage} from '@/hooks/useAutoOnePage';
import {filledTemplateResume, hasFilledTemplateResume, templateExample} from '@/utils/templateExamples';
import type {ResumeData} from '@/types/resume';
import {ResumeStylesPanel} from './ResumeStylesPanel';
import {ResumeMaterialDialog,ResumeMaterialSources,useMaterialCollection,useMaterialProgress,type MaterialPanel} from './ResumeMaterials';
import {activeMaterialReferences,isMaterialKind,type MaterialKind} from './resume-materials';
import {store} from './sync';
import {ResumeAnnotations, type ResumeReview} from './ResumeAnnotations';

const tabs = [
  {id:'style',label:'模块与样式',mobileLabel:'样式',Icon:Settings2},
  {id:'edit',label:'内容编辑',mobileLabel:'内容',Icon:Edit3},
  {id:'preview',label:'简历预览',mobileLabel:'预览',Icon:Eye},
] as const;
type Tab = typeof tabs[number]['id'];
const narrowQuery = '(max-width: 900px)';
function subscribeToWidth(callback: ()=>void) {
  const query = matchMedia(narrowQuery);
  query.addEventListener('change',callback);
  return ()=>query.removeEventListener('change',callback);
}
const narrowSnapshot = ()=>matchMedia(narrowQuery).matches;

export function Preview({resume,onSelect,review}: {
  resume:ResumeData; onSelect?:(id:string)=>void; review?:ResumeReview;
}) {
  const paper = useRef<HTMLDivElement>(null);
  const frame = useRef<HTMLDivElement>(null);
  const [scale,setScale] = useState(.62);
  const [previewMode,setPreviewMode] = useState<'actual'|'example'>();
  const actual = useMemo(()=>filledTemplateResume(resume),[resume]);
  const showExample = !!resume.templateExamples &&
    (previewMode === 'example' || (!previewMode && !hasFilledTemplateResume(actual)));
  const template = DEFAULT_TEMPLATES.find(t=>t.id === resume.templateId) ?? DEFAULT_TEMPLATES[0];
  const font = normalizeFontFamily(resume.globalSettings.fontFamily);
  const pagePadding = resume.globalSettings.pagePadding ?? 0;
  const autoOnePage = !!resume.globalSettings.autoOnePage;
  const layout = useAutoOnePage({contentRef:paper,content:actual,pagePadding,enabled:autoOnePage});
  const guideCount = Math.min(20,layout.pageCount-1);
  const sideSpace = review ? 58 : 32;

  useEffect(()=>{void preloadFontFamily(font).catch(()=>{});},[font]);
  useEffect(()=>{
    const node = frame.current!;
    const fit = ()=>setScale(Math.max(.06,Math.min(1,(node.clientWidth-sideSpace)/794)));
    const observer = new ResizeObserver(fit);
    fit();
    observer.observe(node);
    return ()=>observer.disconnect();
  },[sideSpace]);

  const selectFromPaper = (event: MouseEvent) => {
    const target = event.target instanceof Element ? event.target : null;
    if (!target || target.closest('a') || window.getSelection()?.isCollapsed === false) return;
    const id = target.closest<HTMLElement>('[data-resume-section-id]')?.dataset.resumeSectionId;
    if (id && resume.menuSections.some(section=>section.id === id)) onSelect?.(id);
  };

  return <div className="preview-scroll" ref={frame} data-testid="resume-preview-pane">
    <style>{RESUME_LAYOUT_CSS}</style>
    <div className="preview-caption">
      {resume.templateExamples ? <div className="preview-content-switch" aria-label="预览内容">
        <button type="button" aria-pressed={!showExample} onClick={()=>setPreviewMode('actual')}>我的内容</button>
        <button type="button" aria-pressed={showExample} onClick={()=>setPreviewMode('example')}>模板示例</button>
      </div> : <span>简历预览</span>}
      {showExample ? <span>仅供参考</span> : <span>{layout.pageCount} 页</span>}
    </div>
    {showExample && <div className="template-reference-paper" data-resume-document
      onClick={selectFromPaper} style={{width:794,minHeight:A4_HEIGHT_PX,padding:pagePadding,fontFamily:font,zoom:scale}}>
      <ResumeTemplate data={{
        ...resume, ...templateExample, templateId:resume.templateId,
        basic:{...templateExample.basic,layout:resume.basic.layout},
        menuSections:resume.menuSections,globalSettings:resume.globalSettings,
      }} template={template}/>
    </div>}
    <div className={'paper-space' + (showExample ? ' resume-export-offstage' : '')}
      aria-hidden={showExample} style={showExample ? undefined : {height:Math.max(A4_HEIGHT_PX,layout.contentHeight)*scale+26}}>
      <div className="paper" style={{transform:`translateX(-50%) scale(${scale})`}}>
        <div id="resume-preview" ref={paper} data-resume-document data-auto-one-page={autoOnePage}
          onClick={selectFromPaper} style={{width:794,minHeight:A4_HEIGHT_PX,padding:pagePadding,fontFamily:font}}>
          <div data-resume-content style={{display:'flow-root',width:'100%',zoom:layout.scaleFactor}}>
            <ResumeTemplate data={actual} template={template}/>
          </div>
        </div>
        {Array.from({length:guideCount},(_,index)=>
          <div key={index} className="resume-page-guide" style={{top:pagePadding+getPageContentHeight(pagePadding)*(index+1)}}>
            <span>第 {index+1} 页结束</span>
          </div>
        )}
      </div>
      {review && <ResumeAnnotations review={review} paper={paper} viewport={frame} scale={scale}/>}
    </div>
    {!showExample && layout.cannotFit && <p className="layout-note">内容较多，预览和导出会保留多页。</p>}
  </div>;
}

export function ResumeWorkbench({resume,jump}: {
  resume:ResumeData; jump?:{id:string};
}) {
  const narrow = useSyncExternalStore(subscribeToWidth,narrowSnapshot);
  const [tab,setTab] = useState<Tab>('edit');
  const [hidden,setHidden] = useState<Tab[]>([]);
  const [materialPanel,setMaterialPanel] = useState<MaterialPanel>();
  const [sourceKind,setSourceKind] = useState<MaterialKind>();
  const style = useRef<ImperativePanelHandle>(null);
  const edit = useRef<ImperativePanelHandle>(null);
  const preview = useRef<ImperativePanelHandle>(null);
  const panels = {style,edit,preview};
  const onCollapse = (id:Tab)=>setHidden(current=>current.includes(id) ? current : [...current,id]);
  const onExpand = (id:Tab)=>setHidden(current=>current.filter(item=>item !== id));
  const selectSection = (id:string) => {
    if (id !== resume.activeSection) store.getState().setActiveSection(id);
    if (narrow) setTab('edit');
    else if (edit.current?.isCollapsed()) edit.current.expand();
  };
  const toggle = (id:Tab)=>{
    const panel = panels[id].current;
    if (panel?.isCollapsed()) panel.expand();
    else if (hidden.length < 2) panel?.collapse();
  };
  useEffect(()=>{
    function keydown(event:KeyboardEvent) {
      if (!(event.ctrlKey || event.metaKey) || event.altKey || event.defaultPrevented) return;
      const target = event.target instanceof Element ? event.target : null;
      if (target?.closest('input, textarea, select, [contenteditable="true"], [role="dialog"], dialog[open]')) return;
      const key = event.key.toLowerCase();
      if (key === 'z' || key === 'y') {
        event.preventDefault();
        if (event.shiftKey || key === 'y') store.getState().redo();
        else store.getState().undo();
      }
    }
    window.addEventListener('keydown',keydown);
    return ()=>window.removeEventListener('keydown',keydown);
  },[]);
  useEffect(()=>{
    if (jump && resume.menuSections.some(section=>section.id === jump.id)) selectSection(jump.id);
  },[jump]);

  const section = resume.activeSection;
  const materialKind = isMaterialKind(section) ? section : undefined;
  const collection = useMaterialCollection();
  const progress = useMaterialProgress(resume,materialKind,collection.items);
  const allSaved = !!collection.items && progress.total > 0 && !progress.pending.length;
  const checkingMaterials = progress.checking || (!collection.items && !collection.error);
  function openMaterials(panel:MaterialPanel) {
    if (collection.items) collection.clearFeedback();
    setMaterialPanel(panel);
  }
  const editing = <div className="edit-pane workbench-column">
    {narrow && <div className="resume-section-strip" aria-label="内容模块">
      {[...resume.menuSections].sort((a,b)=>a.order-b.order).map(section=>
        <button aria-pressed={resume.activeSection === section.id} key={section.id}
          onClick={()=>selectSection(section.id)}>{section.title}{!section.enabled && ' · 隐藏'}</button>
      )}
    </div>}
    <EditPanel key={String(!!resume.templateExamples)} actions={materialKind &&
      <div className="toolbar material-editor-actions">
        <button onClick={()=>openMaterials({mode:'pick',kind:materialKind})}>从素材库选</button>
        <button type="button" disabled={allSaved || checkingMaterials} onClick={()=>openMaterials({mode:'save',kind:materialKind})}>
          {checkingMaterials ? '正在核对素材…' : allSaved ? '已存为素材' : '存为素材'}
        </button>
        {activeMaterialReferences(resume,materialKind).length > 0 &&
          <button type="button" onClick={()=>setSourceKind(materialKind)}>查看素材来源</button>}
      </div>}/>
  </div>;
  const stylePane = <ResumeStylesPanel resume={resume} onSelect={selectSection}/>;
  const paper = <Preview resume={resume} onSelect={selectSection}/>;
  const divider = (label:string)=><PanelResizeHandle className="workbench-divider" aria-label={label}><GripVertical size={12}/></PanelResizeHandle>;

  return <section className="resume-workbench" aria-label="简历工作台">
    <div className="workbench-switches" aria-label="工作台面板">
      {tabs.map(({id,label,mobileLabel,Icon})=><button key={id}
        aria-pressed={narrow ? tab === id : !hidden.includes(id)}
        disabled={!narrow && hidden.length === 2 && !hidden.includes(id)}
        onClick={()=>narrow ? setTab(id) : toggle(id)}><Icon size={15}/>{narrow ? mobileLabel : label}</button>)}
    </div>
    {narrow ? <div className="workbench-area workbench-narrow">
      <section hidden={tab !== 'style'} aria-label="模块与样式" className="workbench-column style-pane">{stylePane}</section>
      <section hidden={tab !== 'edit'} aria-label="内容编辑" className="workbench-column">{editing}</section>
      <section className={'workbench-column preview-pane' + (tab !== 'preview' ? ' preview-offstage' : '')}
        aria-label="简历预览" aria-hidden={tab !== 'preview'}>{paper}</section>
    </div> : <div className="workbench-area">
      <PanelGroup direction="horizontal" autoSaveId="miora-resume-workbench-v1">
        <Panel id="style" order={1} ref={style} defaultSize={26} minSize={20} collapsible
          onCollapse={()=>onCollapse('style')} onExpand={()=>onExpand('style')}>
          <section className="workbench-column style-pane" aria-label="模块与样式" aria-hidden={hidden.includes('style')}>{stylePane}</section>
        </Panel>
        {divider('调整样式区和编辑区宽度')}
        <Panel id="edit" order={2} ref={edit} defaultSize={32} minSize={24} collapsible
          onCollapse={()=>onCollapse('edit')} onExpand={()=>onExpand('edit')}>
          <section className="workbench-column" aria-label="内容编辑" aria-hidden={hidden.includes('edit')}>{editing}</section>
        </Panel>
        {divider('调整编辑区和预览区宽度')}
        <Panel id="preview" order={3} ref={preview} defaultSize={42} minSize={29} collapsible
          onCollapse={()=>onCollapse('preview')} onExpand={()=>onExpand('preview')}>
          <section className="workbench-column preview-pane" aria-label="简历预览" aria-hidden={hidden.includes('preview')}>{paper}</section>
        </Panel>
      </PanelGroup>
    </div>}
    {materialPanel && <ResumeMaterialDialog panel={materialPanel} resume={resume} collection={collection} progress={progress}
      close={()=>setMaterialPanel(undefined)}/>}
    {sourceKind && <ResumeMaterialSources resume={resume} kind={sourceKind} collection={collection} close={()=>setSourceKind(undefined)}/>}
  </section>;
}
