// Source-faithful Magic Patterns Invoice Studio visual primitives only.
// Scaffolding is local to Settings, not a second global design system.
import React, { useLayoutEffect, useRef } from 'react';
import { X } from 'lucide-react';
import { LayoutGroup, motion, useReducedMotion } from 'framer-motion';
const MOTION_EASE = [0.16, 1, 0.3, 1] as const;

export function Button({children,onClick,kind='outline',type='button',disabled=false,className='',title,workflow=false,'aria-label':ariaLabel}:{children:React.ReactNode;onClick?:()=>void;kind?:'primary'|'outline'|'danger'|'ghost';type?:'button'|'submit';disabled?:boolean;className?:string;title?:string;workflow?:boolean;'aria-label'?:string}){
return <button type={type} onClick={onClick} disabled={disabled} title={title} aria-label={ariaLabel} data-erp-workflow-action={workflow?'complete':undefined} className={'ref-action inline-flex shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-md border px-3 text-[13px] font-medium transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal-600 disabled:pointer-events-none disabled:opacity-50 [&_svg]:size-4 [&_svg]:shrink-0 '+(workflow?'h-12 px-4 ':'h-9 ')+(kind==='primary'?'ref-button-primary border-teal-600 bg-teal-600 text-white hover:bg-teal-700':kind==='danger'?'border-danger/25 bg-danger-bg text-danger hover:border-danger/40':kind==='ghost'?'border-transparent bg-transparent text-ink-600 hover:bg-ink-50 hover:text-ink':'ref-button-outline border-ink-200 bg-card text-ink-700 hover:border-teal-300 hover:bg-teal-50/60 hover:text-ink')+' '+className}>{children}</button>}

/** Keyboard-accessible modal shared by the pinned Magic Settings previews.
 * Uses the existing source markup and visual classes; focus is isolated to the
 * topmost dialog and returns to the activating control after it closes.
 */
export function Modal({title,children,onClose,footer,wide=false}:{title:string;children:React.ReactNode;onClose:()=>void;footer?:React.ReactNode;wide?:boolean}){
  const reduced=useReducedMotion();
  const dialogRef=useRef<HTMLElement|null>(null);
  // Capture before React commits an autoFocus child; a layout effect is too late.
  const openerRef=useRef<HTMLElement|null>(typeof document==="undefined"?null:document.activeElement instanceof HTMLElement?document.activeElement:null);
  const onCloseRef=useRef(onClose);
  onCloseRef.current=onClose;

  useLayoutEffect(()=>{
    const dialog=dialogRef.current;
    if(!dialog)return;
    const topmost=()=>Array.from(document.querySelectorAll<HTMLElement>('[role="dialog"][aria-modal="true"]')).at(-1)===dialog;
    const focusables=()=>{
      const query='a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
      return Array.from(dialog.querySelectorAll<HTMLElement>(query)).filter(el=>
        !el.closest('[inert], [aria-hidden="true"]') &&
        el.getClientRects().length>0 &&
        getComputedStyle(el).visibility!=='hidden'
      );
    };
    const initial=dialog.querySelector<HTMLElement>('[data-modal-initial-focus], [autofocus]');
    if(!dialog.contains(document.activeElement)){
      (initial&&initial.getClientRects().length>0?initial:focusables()[0]??dialog).focus();
    }
    const onKey=(event:KeyboardEvent)=>{
      if(!topmost())return;
      if(event.key==='Escape'){
        if(document.querySelector('[role="listbox"],[role="menu"]'))return;
        event.preventDefault();
        event.stopPropagation();
        onCloseRef.current();
        return;
      }
      if(event.key!=='Tab')return;
      const available=focusables();
      if(available.length===0){event.preventDefault();dialog.focus();return;}
      const first=available[0],last=available[available.length-1];
      const active=document.activeElement;
      if(!dialog.contains(active)){
        event.preventDefault();(event.shiftKey?last:first).focus();
      }else if(event.shiftKey && (active===first||active===dialog)){
        event.preventDefault();last.focus();
      }else if(!event.shiftKey && active===last){
        event.preventDefault();first.focus();
      }
    };
    const onFocus=(event:FocusEvent)=>{
      if(!topmost()||dialog.contains(event.target as Node))return;
      (focusables()[0]??dialog).focus();
    };
    document.addEventListener('keydown',onKey,true);
    document.addEventListener('focusin',onFocus,true);
    return ()=>{
      document.removeEventListener('keydown',onKey,true);
      document.removeEventListener('focusin',onFocus,true);
      const opener=openerRef.current;
      if(opener?.isConnected && !opener.hasAttribute('disabled'))opener.focus();
    };
  },[]);

  return <motion.div initial={{opacity:0}} animate={{opacity:1}} transition={{duration:reduced?0:0.16,ease:'easeOut'}} className="fixed inset-0 z-[100] flex items-center justify-center bg-ink/50 p-3" onMouseDown={e=>{if(e.target===e.currentTarget)onClose()}}>
    <motion.section ref={dialogRef} tabIndex={-1} initial={reduced?false:{opacity:0,y:8,scale:0.98}} animate={{opacity:1,y:0,scale:1}} transition={{duration:0.18,ease:MOTION_EASE}} role="dialog" aria-modal="true" aria-label={title} className={(wide?'max-w-3xl ':'max-w-xl ')+"flex max-h-[90vh] w-full flex-col rounded-xl border border-ink-100 bg-card shadow-pop"}>
      <header className="flex items-center justify-between border-b border-ink-100 px-4 py-3"><h2 className="text-base font-semibold text-ink">{title}</h2><button type="button" className="flex size-9 items-center justify-center rounded-md text-ink-500 transition-colors hover:bg-ink-50 hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-500/40" aria-label="Close" onClick={onClose}><X className="size-4"/></button></header>
      <div className="min-h-0 flex-1 overflow-y-auto p-4">{children}</div>
      {footer&&<footer className="flex flex-wrap justify-end gap-2 border-t border-ink-100 px-4 py-3">{footer}</footer>}
    </motion.section>
  </motion.div>}

export function Segmented({options,value,onChange,label}:{options:{id:string;label:string}[];value:string;onChange:(id:string)=>void;label:string}){
  const reduced=useReducedMotion();const scope=React.useId();
  return <LayoutGroup id={scope}><div role="radiogroup" aria-label={label} data-sabab-segmented="" className="inline-flex h-9 shrink-0 items-center gap-0.5 rounded-md border border-border bg-card p-[3px]">
    {options.map(o=>{const active=o.id===value;return <button key={o.id} type="button" role="radio" aria-checked={active} onClick={()=>onChange(o.id)} className={'relative inline-flex h-full items-center justify-center whitespace-nowrap rounded-[5px] px-2.5 text-xs font-medium leading-none transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-500 '+(active?'text-inverse-foreground':'text-ink-500 hover:text-ink')}>
      {active&&<motion.span aria-hidden="true" data-sabab-segmented-thumb="" layoutId={reduced?undefined:'segmented-active'} transition={reduced?{duration:0}:{type:'spring',stiffness:520,damping:38,mass:0.7}} className="pointer-events-none absolute inset-0 rounded-[5px] bg-inverse"/>}
      <span className="relative z-[1]">{o.label}</span></button>})}
  </div></LayoutGroup>}

