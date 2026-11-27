// Existing titles use the platform tooltip. For icon buttons that only have an
// accessible name, show that same name above scroll containers and popovers.
export function installIconButtonHints(){
  const hint=document.createElement('div');
  hint.className='icon-button-hint';hint.popover='manual';
  hint.setAttribute('role','tooltip');
  document.body.append(hint);
  let active:HTMLElement|undefined,timer:number|undefined;
  function hide(){
    if(!active)return;
    window.clearTimeout(timer);active=undefined;hint.hidePopover();
  }
  function enter(event:Event){
    const button=event.target instanceof Element?event.target.closest<HTMLElement>('button,[role="button"]'):null;
    if(button && button===active)return;
    hide();
    if(!button || button.title || !(button.hasAttribute('aria-label') || button.hasAttribute('aria-labelledby')) || /[\p{L}\p{N}]/u.test(button.innerText))return;
    active=button;
    timer=window.setTimeout(()=>{
      if(!button.isConnected || !button.checkVisibility())return;
      const label=button.getAttribute('aria-label') || button.getAttribute('aria-labelledby')?.split(/\s+/).map(id=>document.getElementById(id)?.textContent).filter(Boolean).join(' ');
      if(!label)return;
      hint.textContent=label;hint.showPopover();
      const anchor=button.getBoundingClientRect(),box=hint.getBoundingClientRect();
      hint.style.left=Math.max(6,Math.min(anchor.left+(anchor.width-box.width)/2,innerWidth-box.width-6))+'px';
      hint.style.top=(anchor.bottom+box.height+12<=innerHeight?anchor.bottom+6:Math.max(6,anchor.top-box.height-6))+'px';
    },450);
  }
  function leave(event:MouseEvent|FocusEvent){
    if(active && !(event.relatedTarget instanceof Node && active.contains(event.relatedTarget)))hide();
  }
  document.addEventListener('pointerover',enter);
  document.addEventListener('pointerout',leave);
  document.addEventListener('focusin',enter);
  document.addEventListener('focusout',leave);
  document.addEventListener('pointerdown',hide,true);
  document.addEventListener('keydown',hide,true);
  document.addEventListener('scroll',hide,true);
  window.addEventListener('blur',hide);
}
