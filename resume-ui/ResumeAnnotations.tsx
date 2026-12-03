import {useLayoutEffect,useRef,useState,type RefObject} from 'react';
import type {ResumeData} from '@/types/resume';

type Point = {index:number;kind:'rewrite'|'project'|'question';target?:string;label:string};
export type ReviewState = {points:Point[];active:number|null;focus:number};
export type ResumeReview = ReviewState & {source:ResumeData;onSelect:(index:number)=>void};
type Position = {index:number;label:string;top:number;left:number;width:number;height:number;pinTop:number};

function locate(paper:HTMLElement, point:Point, source:ResumeData) {
  const target = point.kind==='project' ? 'projects' : point.target;
  if (!target) return null;
  const [section,index] = target.split(':');
  const part = paper.querySelector<HTMLElement>('[data-resume-section-id="'+CSS.escape(section)+'"]');
  if (!part || index===undefined || (section!=='experience' && section!=='projects')) return part;
  const id = source[section]?.[Number(index)]?.id;
  return id ? part.querySelector<HTMLElement>('[data-resume-entry-id="'+CSS.escape(id)+'"]') ?? part : part;
}

export function ResumeAnnotations({review,paper,viewport,scale}:{
  review:ResumeReview;paper:RefObject<HTMLDivElement>;viewport:RefObject<HTMLDivElement>;scale:number;
}) {
  const layer=useRef<HTMLDivElement>(null);
  const lastFocus=useRef<number>();
  const [positions,setPositions]=useState<Position[]>([]);
  const {active,focus,points,source}=review;

  useLayoutEffect(()=>{
    const element=layer.current, page=paper.current, scroll=viewport.current;
    if (!element || !page || !scroll || !points.length) {
      setPositions(current=>current.length ? [] : current);
      return;
    }
    let raf=0;
    const update=()=>{
      const area=element.getBoundingClientRect();
      const targets=points.flatMap(point=>{
        const node=locate(page,point,source);
        if (!node) return [];
        const rect=node.getBoundingClientRect();
        return [{index:point.index,label:point.label,left:rect.left-area.left,top:rect.top-area.top,
          height:rect.height,width:rect.width,pinTop:rect.top-area.top}];
      }).sort((a,b)=>a.top-b.top);
      for (let i=1;i<targets.length;i++) {
        targets[i].pinTop=Math.max(targets[i].top,targets[i-1].pinTop+27);
      }
      setPositions(targets);
      const focused=targets.find(point=>point.index===active);
      if (focused && lastFocus.current!==focus) {
        lastFocus.current=focus;
        scroll.scrollTop+=area.top+focused.top-scroll.getBoundingClientRect().top-34;
      }
    };
    const schedule=()=>{
      cancelAnimationFrame(raf);
      raf=requestAnimationFrame(update);
    };
    const observer=new ResizeObserver(schedule);
    observer.observe(page);
    observer.observe(element);
    for (const point of points) {
      const node=locate(page,point,source);
      if (node) observer.observe(node);
    }
    schedule();
    return()=>{observer.disconnect();cancelAnimationFrame(raf);};
  },[active,focus,paper,points,scale,source,viewport]);

  const chosen=positions.find(point=>point.index===active);
  return <div className="resume-note-layer" ref={layer}>
    {chosen && <div aria-hidden="true" className="resume-note-highlight"
      style={{left:chosen.left,top:chosen.top,width:chosen.width,height:chosen.height}}/>}
    {positions.map(point=><button type="button" key={point.index}
      className="resume-note-pin" style={{top:point.pinTop}}
      aria-pressed={point.index===active} aria-label={point.label}
      onClick={()=>review.onSelect(point.index)}>{point.index+1}</button>)}
  </div>;
}

