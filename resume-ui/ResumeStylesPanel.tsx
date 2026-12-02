import {ArrowDown, ArrowUp, Eye, EyeOff, GripVertical, Plus, Trash2} from 'lucide-react';
import {Reorder, useDragControls} from 'framer-motion';
import {DEFAULT_TEMPLATES} from '@/config';
import {STANDARD_MODULES} from '@/config/modules';
import SectionIcon from '@/components/shared/SectionIcon';
import {THEME_COLORS, type MenuSection, type ResumeData, type ResumeDateFormat} from '@/types/resume';
import {getFontOptions, normalizeFontFamily} from '@/utils/fonts';
import {useTranslations} from '@/i18n/compat/client';
import {store} from './sync';

const typography = [
  ['baseFontSize', '正文字号', 8, 30, .5, 14],
  ['headerSize', '模块标题字号', 12, 60, 1, 18],
  ['subheaderSize', '条目标题字号', 10, 40, 1, 14],
  ['lineHeight', '行高', 1, 3, .1, 1.5],
] as const;
const spacing = [
  ['pagePadding', '页边距', 0, 100, 1, 16],
  ['sectionSpacing', '模块间距', 0, 80, 1, 16],
  ['paragraphSpacing', '段落间距', 0, 60, 1, 8],
] as const;
const modes = [
  ['useIconMode', '显示模块图标'],
  ['centerSubtitle', '副标题居中'],
  ['flexibleHeaderLayout', '长标题布局'],
  ['autoOnePage', '尽量排成一页'],
] as const;
const dates = [
  ['YYYY/MM', '2024/06'], ['YYYY.MM','2024.06'], ['YYYY-MM','2024-06'],
  ['MM/YYYY','06/2024'], ['short-month','Jun 2024'],
] as const;

function ModuleRow({section, selected, first, last, onSelect, onMove, onRemove}: {
  section: MenuSection;
  selected: boolean;
  first: boolean;
  last: boolean;
  onSelect: () => void;
  onMove: (delta: number) => void;
  onRemove: () => void;
}) {
  const controls = useDragControls();

  return <Reorder.Item value={section.id} dragListener={false} dragControls={controls}
    className="resume-module-row" data-selected={selected}>
    <button className="module-grip" aria-label={'拖动排序：' + section.title}
      onPointerDown={event => controls.start(event)}
      onKeyDown={event => {
        if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
          event.preventDefault();
          onMove(event.key === 'ArrowUp' ? -1 : 1);
        }
      }}><GripVertical size={14}/></button>
    <button className="module-name" aria-pressed={selected} onClick={onSelect}>
      <SectionIcon icon={section.icon}/><span>{section.title}</span>
    </button>
    <div className="module-controls">
      <button aria-label={(section.enabled ? '隐藏' : '显示') + section.title}
        onClick={()=>store.getState().toggleSectionVisibility(section.id)}>{section.enabled ? <Eye size={14}/> : <EyeOff size={14}/>}</button>
      <button aria-label={'上移' + section.title} disabled={first} onClick={()=>onMove(-1)}><ArrowUp size={13}/></button>
      <button aria-label={'下移' + section.title} disabled={last} onClick={()=>onMove(1)}><ArrowDown size={13}/></button>
      <button aria-label={'移除模块：' + section.title} onClick={onRemove}><Trash2 size={13}/></button>
    </div>
  </Reorder.Item>;
}

export function ResumeStylesPanel({resume, onSelect}: {
  resume: ResumeData;
  onSelect: (id: string) => void;
}) {
  const t = useTranslations('workbench.sidePanel');
  const sections = [...resume.menuSections].sort((a,b)=>a.order-b.order);
  const basic = sections.find(section=>section.id === 'basic');
  const movable = sections.filter(section=>section.id !== 'basic');
  const ids = movable.map(section=>section.id);
  const template = DEFAULT_TEMPLATES.find(option=>option.id === resume.templateId) ?? DEFAULT_TEMPLATES[0];
  const available = (template.availableSections ?? []).map(id=>STANDARD_MODULES[id])
    .filter(section=>section && !sections.some(used=>used.id === section.id));
  const settings = resume.globalSettings;
  const change = (updates: Partial<ResumeData['globalSettings']>)=>store.getState().updateGlobalSettings(updates);

  const reorder = (order: string[]) => {
    const byId = new Map(movable.map(section => [section.id,section]));
    store.getState().updateMenuSections([...(basic ? [basic] : []), ...order.map(id=>byId.get(id)!)]
      .map((section,index)=>({...section,order:index})));
  };
  const move = (index: number,delta: number)=>{
    const destination = index + delta;
    if (destination < 0 || destination >= ids.length) return;
    const reordered = [...ids];
    [reordered[index],reordered[destination]] = [reordered[destination],reordered[index]];
    reorder(reordered);
  };
  const remove = (section: MenuSection) => {
    const custom = section.id.startsWith('custom-');
    if (!confirm(custom ? '删除“' + section.title + '”及其内容？' : '从版面移除“' + section.title + '”？重新添加可恢复原有内容。')) return;
    const menuSections = sections.filter(item=>item.id !== section.id).map((item,order)=>({...item,order}));
    const customData = {...resume.customData};
    if (custom) delete customData[section.id];
    store.getState().updateResume(resume.id,{
      menuSections, customData,
      activeSection:resume.activeSection === section.id ? basic?.id ?? menuSections[0]?.id ?? 'basic' : resume.activeSection,
    });
  };
  const add = (id: string) => {
    if (id === 'custom') {
      id = 'custom-' + crypto.randomUUID();
      store.getState().createCustomSection({id,title:'自定义模块',icon:'',enabled:true,order:sections.length});
    } else {
      const section = STANDARD_MODULES[id];
      if (!section || sections.some(item=>item.id === id)) return;
      store.getState().updateResume(resume.id,{
        menuSections:[...sections,{id,title:t('layout.standardSections.' + section.titleKey),icon:section.icon,enabled:true,order:sections.length}],
        activeSection:id,
      });
    }
    onSelect(id);
  };

  const numbers = (rows: typeof typography | typeof spacing) => rows.map(([key,label,min,max,step,fallback])=>
    <label key={key}>{label}<input type="number" min={min} max={max} step={step} value={settings[key] ?? fallback}
      onChange={event=>{
        const value = event.target.valueAsNumber;
        if (value >= min && value <= max) change({[key]:value});
      }}/></label>
  );

  return <div className="resume-style-content">
    <section className="resume-style-card">
      <h3>内容模块</h3>
      {basic && <button className="module-basic" aria-pressed={resume.activeSection === basic.id}
        onClick={()=>onSelect(basic.id)}><SectionIcon icon={basic.icon}/>{basic.title}</button>}
      <Reorder.Group as="ul" axis="y" values={ids} onReorder={reorder} className="resume-module-list">
        {movable.map((section,index)=><ModuleRow key={section.id} section={section}
          selected={resume.activeSection === section.id} first={index === 0} last={index === movable.length - 1}
          onSelect={()=>onSelect(section.id)} onMove={delta=>move(index,delta)} onRemove={()=>remove(section)}/>)}
      </Reorder.Group>
      <label className="add-module"><Plus size={15}/>
        <select aria-label="添加模块" value="" onChange={event=>add(event.target.value)}>
          <option value="" disabled>添加模块</option>
          {available.map(section=><option key={section.id} value={section.id}>{t('layout.standardSections.' + section.titleKey)}</option>)}
          <option value="custom">自定义模块</option>
        </select>
      </label>
    </section>
    <section className="resume-style-card">
      <h3>主题色</h3>
      <div className="resume-swatches">
        {THEME_COLORS.map(color=><button key={color} className="resume-swatch" style={{backgroundColor:color}}
          aria-label={'主题色 ' + color} aria-pressed={settings.themeColor === color} onClick={()=>change({themeColor:color})}/>)}
      </div>
      <label className="style-select">自定义主题色
        <input type="color" value={/^#[0-9a-f]{6}$/i.test(settings.themeColor ?? '') ? settings.themeColor : '#7554a5'}
          onChange={event=>change({themeColor:event.target.value})}/>
      </label>
    </section>
    <section className="resume-style-card">
      <h3>字体与字号</h3>
      <label className="style-select">简历字体<select value={normalizeFontFamily(settings.fontFamily)}
        onChange={event=>change({fontFamily:event.target.value})}>
        {getFontOptions(key=>t('typography.font.' + key)).map(font=><option key={font.value} value={font.value}>{font.label}</option>)}
      </select></label>
      <div className="resume-style-numbers">{numbers(typography)}</div>
    </section>
    <section className="resume-style-card">
      <h3>间距</h3>
      <div className="resume-style-numbers">{numbers(spacing)}</div>
    </section>
    <section className="resume-style-card">
      <h3>显示与日期</h3>
      <label className="style-select">日期格式<select value={settings.dateFormat ?? 'YYYY/MM'}
        onChange={event=>change({dateFormat:event.target.value as ResumeDateFormat})}>
        {dates.map(([value,label])=><option value={value} key={value}>{label}</option>)}
      </select></label>
      {modes.map(([key,label])=><label className="style-switch" key={key}>
        <input type="checkbox" checked={!!settings[key]} onChange={event=>change({[key]:event.target.checked})}/>{label}
      </label>)}
    </section>
  </div>;
}
