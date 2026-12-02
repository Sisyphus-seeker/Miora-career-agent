import {useEffect, useRef, useState} from 'react';
import {ArrowLeft, Check, Copy, LayoutTemplate, Pencil, Plus, Trash2, Upload, X} from 'lucide-react';
import {DEFAULT_TEMPLATES} from '@/config';
import ResumeTemplate from '@/components/templates';
import type {ResumeData} from '@/types/resume';
import {normalizeFontFamily, preloadFontFamily} from '@/utils/fonts';
import {RESUME_LAYOUT_CSS} from '@/utils/resumeLayout';
import {initialResumeState} from '@/config/initialResumeData';
import {THEME_COLORS} from '@/types/resume';
import {filledTemplateResume} from '@/utils/templateExamples';

const paperWidth = 794;
const snapshot = (id: string) => '/resume-editor/template-snapshots/zh/' + id + '.png';
const displayDate = new Intl.DateTimeFormat('zh-CN', {dateStyle:'medium'});

function ResumeThumbnail({resume}: {resume: ResumeData}) {
  const frame = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(0);
  const template = DEFAULT_TEMPLATES.find(item => item.id === resume.templateId) ?? DEFAULT_TEMPLATES[0];
  const font = normalizeFontFamily(resume.globalSettings.fontFamily);

  useEffect(() => {
    const node = frame.current!;
    node.inert = true;
    const observer = new ResizeObserver(([entry]) => setScale(entry.contentRect.width / paperWidth));
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {void preloadFontFamily(font).catch(() => {});}, [font]);

  return <div className="resume-thumbnail" ref={frame} aria-hidden="true">
    <div className="resume-thumbnail-page" data-resume-document style={{
      width:paperWidth, transform:`scale(${scale})`, fontFamily:font,
      padding:resume.globalSettings.pagePadding ?? 32,
    }}>
      <ResumeTemplate data={resume} template={template}/>
    </div>
  </div>;
}

export function ResumeGallery({resumes, importing, onCreate, onTemplates, onImport, onOpen, onCopy, onDelete}: {
  resumes: ResumeData[];
  importing: boolean;
  onCreate: () => void;
  onTemplates: () => void;
  onImport: () => void;
  onOpen: (id: string) => void;
  onCopy: (id: string) => void;
  onDelete: (id: string) => void;
}) {
  return <section className="resume-library" aria-label="简历列表">
    <style>{RESUME_LAYOUT_CSS}</style>
    <div className="resume-library-actions">
      <button onClick={onTemplates}><LayoutTemplate size={16}/>简历模板</button>
      <button onClick={onImport} disabled={importing} title="导入 JSON、Markdown 或 PDF">
        <Upload size={16}/>{importing ? '正在导入…' : '导入简历'}
      </button>
    </div>
    <div className="resume-grid">
      <button className="new-resume-card" onClick={onCreate}>
        <span className="new-resume-icon"><Plus size={26}/></span>
        <strong>新建简历</strong>
      </button>
      {resumes.map(resume => {
        const template = DEFAULT_TEMPLATES.find(item => item.id === resume.templateId) ?? DEFAULT_TEMPLATES[0];
        const date = new Date(resume.updatedAt);
        return <article className="resume-card" key={resume.id}>
          <div className="resume-card-document">
            <ResumeThumbnail resume={filledTemplateResume(resume)}/>
            <div className="resume-card-title">
              <strong>{resume.title}</strong>
              <span>{template.name}{Number.isNaN(date.valueOf()) ? '' : ' · ' + displayDate.format(date)}</span>
            </div>
            <button className="resume-card-hit-area" tabIndex={-1} onClick={() => onOpen(resume.id)} aria-label={'打开简历：' + resume.title}/>
          </div>
          <div className="card-actions">
            <button onClick={() => onOpen(resume.id)} aria-label={'编辑简历：' + resume.title}><Pencil size={14}/>编辑</button>
            <button onClick={() => onCopy(resume.id)} aria-label={'复制简历：' + resume.title}><Copy size={14}/>复制</button>
            <button onClick={() => onDelete(resume.id)} aria-label={'删除简历：' + resume.title}><Trash2 size={14}/>删除</button>
          </div>
        </article>;
      })}
    </div>
  </section>;
}

function TemplatePaper({template,color,large=false}: {
  template:typeof DEFAULT_TEMPLATES[number]; color:string; large?:boolean;
}) {
  const sample = {
    ...initialResumeState,
    id:'template-' + template.id,
    templateId:template.id,
    basic:{...initialResumeState.basic,layout:template.basic.layout},
    globalSettings:{...initialResumeState.globalSettings,themeColor:color,
      pagePadding:template.spacing.contentPadding,sectionSpacing:template.spacing.sectionGap,paragraphSpacing:template.spacing.itemGap},
  } as ResumeData;
  return <div className={'template-paper' + (large ? ' template-paper-large' : '')}><ResumeThumbnail resume={sample}/></div>;
}

export function TemplatePicker({currentTemplate, library=false, onClose, onApply}: {
  currentTemplate?: string;
  library?: boolean;
  onClose: () => void;
  onApply: (id: string, examples: boolean, color?:string) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [selection, setSelection] = useState<string>();
  const [color,setColor] = useState('');
  const lastChoice = useRef('');
  const previewTitle = useRef<HTMLHeadingElement>(null);
  const selected = DEFAULT_TEMPLATES.find(template => template.id === selection);
  const switching = currentTemplate !== undefined;

  useEffect(() => {dialog.current!.showModal();}, []);
  useEffect(() => {
    if (selected) previewTitle.current?.focus();
    else if (lastChoice.current) dialog.current?.querySelector<HTMLButtonElement>(
      '[data-template="' + lastChoice.current + '"]',
    )?.focus();
  }, [selected]);

  return <dialog ref={dialog} className="resume-dialog template-dialog" aria-labelledby="template-picker-heading"
    onCancel={event => {event.preventDefault();onClose();}}>
    <div className="dialog-heading">
      {selected && <button className="icon-btn" onClick={() => setSelection(undefined)} aria-label="返回模板列表"><ArrowLeft size={19}/></button>}
      <h2 id="template-picker-heading" ref={previewTitle} tabIndex={-1}>{selected?.name ?? (switching ? '切换模板' : library ? '简历模板库' : '选择简历模板')}</h2>
      <button className="icon-btn" onClick={onClose} aria-label="关闭模板选择"><X size={20}/></button>
    </div>
    {selected ? <div className="template-detail">
      {color ? <TemplatePaper template={selected} color={color} large/>
        : <img className="template-large-preview" src={snapshot(selected.id)} alt={selected.name + '的完整简历示例'}/>}
      <div className="template-detail-actions">
        <p>{selected.description}</p>
        <p className="template-example-note">示例会保留为填写提示，导出时只使用你填写的内容。</p>
        <button className="primary" onClick={() => onApply(selected.id,true,color || undefined)}>
          {switching ? '应用此模板' : '使用此模板'}
        </button>
      </div>
    </div> : <>
      {library && <div className="template-colors">
        <span>预览主题色</span>
        <button className="template-use-default" aria-pressed={!color} onClick={()=>setColor('')}>模板默认</button>
        <div className="resume-swatches">
          {THEME_COLORS.slice(7).map(value=><button className="resume-swatch" key={value} style={{backgroundColor:value}}
            aria-label={'预览主题色 ' + value} aria-pressed={color === value} onClick={()=>setColor(value)}/>)}
        </div>
      </div>}
      {!switching && !library && <button className="blank-resume-button" onClick={() => onApply('classic',false)}>
        <Plus size={17}/>直接创建空白简历
      </button>}
      <div className="template-grid">
        {DEFAULT_TEMPLATES.map(template => <button className="template-option" key={template.id}
          data-template={template.id} onClick={() => {
            lastChoice.current = template.id;
            setSelection(template.id);
          }}>
          {color ? <TemplatePaper template={template} color={color}/> : <img src={snapshot(template.id)} alt="" decoding="async" draggable={false}/>}
          <span>{template.name}{currentTemplate === template.id && <Check size={15} aria-label="当前模板"/>}</span>
        </button>)}
      </div>
    </>}
  </dialog>;
}
