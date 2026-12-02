import {useEffect, useRef} from 'react';
import {Braces, FileImage, FileText, Printer, X} from 'lucide-react';

const formats = [
  {id:'pdf',label:'A4 PDF',detail:'按 A4 分页生成，保留版式。',Icon:FileText},
  {id:'long-pdf',label:'长页 PDF',detail:'连续单页，适合屏幕阅读。',Icon:FileText},
  {id:'png',label:'PNG 长图',detail:'把整份简历保存为一张图片。',Icon:FileImage},
  {id:'print',label:'打印 / 另存 PDF',detail:'打开本机打印窗口，保存带文字的 PDF。',Icon:Printer},
  {id:'json',label:'JSON 配置',detail:'保留内容和排版，可再次导入编辑。',Icon:Braces},
  {id:'md',label:'Markdown',detail:'导出可编辑的纯文本结构。',Icon:FileText},
] as const;
export type ExportFormat = typeof formats[number]['id'];

export function ResumeExportDialog({running,onClose,onExport}: {
  running: ExportFormat | null;
  onClose: () => void;
  onExport: (format:ExportFormat) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(()=>{dialog.current?.showModal();},[]);
  return <dialog ref={dialog} className="resume-dialog resume-export-dialog" aria-labelledby="resume-export-heading"
    onCancel={event=>{event.preventDefault();if (!running) onClose();}}>
    <div className="dialog-heading">
      <h2 id="resume-export-heading">导出简历</h2>
      <button className="icon-btn" aria-label="关闭导出" disabled={!!running} onClick={onClose}><X size={20}/></button>
    </div>
    <div className="resume-export-grid">
      {formats.map(({id,label,detail,Icon})=><button key={id} disabled={!!running} type="button" onClick={()=>onExport(id)}>
        <span className="export-format-icon"><Icon size={20}/></span>
        <span><strong>{label}</strong><small>{running === id ? '正在准备…' : detail}</small></span>
      </button>)}
    </div>
  </dialog>;
}
