// Existing titles use the platform tooltip. Elements with `data-hint`, or icon-only
// buttons that expose an accessible name without `title`, show a fast top-layer popover.
export function installIconButtonHints() {
  const hint = document.createElement('div');
  hint.className = 'icon-button-hint';
  hint.popover = 'manual';
  hint.setAttribute('role', 'tooltip');
  document.body.append(hint);
  let active: HTMLElement | undefined;
  let timer: number | undefined;
  function hide() {
    if (!active) return;
    window.clearTimeout(timer);
    active = undefined;
    hint.hidePopover();
  }
  function enter(event: Event) {
    const target =
      event.target instanceof Element
        ? event.target.closest<HTMLElement>('[data-hint],button,[role="button"]')
        : null;
    if (target && target === active) return;
    hide();
    if (!target) return;
    const explicitHint = target.getAttribute('data-hint');
    if (
      !explicitHint &&
      (target.title ||
        !(target.hasAttribute('aria-label') || target.hasAttribute('aria-labelledby')) ||
        /[\p{L}\p{N}]/u.test(target.innerText))
    ) {
      return;
    }
    active = target;
    timer = window.setTimeout(() => {
      if (!target.isConnected || !target.checkVisibility()) return;
      const label =
        explicitHint ||
        target.getAttribute('aria-label') ||
        target
          .getAttribute('aria-labelledby')
          ?.split(/\s+/)
          .map((id) => document.getElementById(id)?.textContent)
          .filter(Boolean)
          .join(' ');
      if (!label) return;
      hint.textContent = label;
      hint.showPopover();
      const anchor = target.getBoundingClientRect();
      const box = hint.getBoundingClientRect();
      hint.style.left =
        Math.max(6, Math.min(anchor.left + (anchor.width - box.width) / 2, innerWidth - box.width - 6)) + 'px';
      hint.style.top =
        (anchor.bottom + box.height + 12 <= innerHeight
          ? anchor.bottom + 6
          : Math.max(6, anchor.top - box.height - 6)) + 'px';
    }, 260);
  }
  function leave(event: MouseEvent | FocusEvent) {
    if (active && !(event.relatedTarget instanceof Node && active.contains(event.relatedTarget))) hide();
  }
  document.addEventListener('pointerover', enter);
  document.addEventListener('pointerout', leave);
  document.addEventListener('focusin', enter);
  document.addEventListener('focusout', leave);
  document.addEventListener('pointerdown', hide, true);
  document.addEventListener('keydown', hide, true);
  document.addEventListener('scroll', hide, true);
  window.addEventListener('blur', hide);
}
