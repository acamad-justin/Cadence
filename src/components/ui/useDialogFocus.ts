'use client';

import { useEffect, useRef } from 'react';

type DialogEntry = {
  node: HTMLElement;
  opener: HTMLElement | null;
  close: () => void;
};
const dialogs: DialogEntry[] = [];
const ownedInert = new Set<HTMLElement>();

const focusableSelector = 'a[href], button, input, select, textarea, summary, [tabindex], [contenteditable="true"]';

function topDialog() {
  return dialogs.at(-1);
}

function canFocus(element: HTMLElement) {
  return element.isConnected && !element.matches(':disabled, [hidden]') &&
    !element.closest('[inert], [hidden]') && element.getClientRects().length > 0 &&
    getComputedStyle(element).visibility !== 'hidden';
}

function focusable(node: HTMLElement) {
  return Array.from(node.querySelectorAll<HTMLElement>(focusableSelector))
    .filter((element) => element.tabIndex >= 0 && canFocus(element));
}

function focusInitial(node: HTMLElement) {
  const initial = node.querySelector<HTMLElement>('[data-dialog-initial-focus]');
  (initial && canFocus(initial) ? initial : focusable(node)[0] ?? node).focus({ preventScroll: true });
}

function synchronizeInert() {
  for (const element of ownedInert) element.inert = false;
  ownedInert.clear();
  let branch: HTMLElement | null = topDialog()?.node ?? null;
  while (branch && branch !== document.body) {
    const parent: HTMLElement | null = branch.parentElement;
    if (!parent) break;
    for (const sibling of Array.from(parent.children)) {
      if (sibling === branch || !(sibling instanceof HTMLElement) || sibling.inert ||
        sibling.matches('script, style, link, meta')) continue;
      sibling.inert = true;
      ownedInert.add(sibling);
    }
    branch = parent;
  }
}

function handleKeydown(event: KeyboardEvent) {
  const entry = topDialog();
  if (!entry) return;
  if (event.key === 'Escape') {
    event.preventDefault();
    event.stopImmediatePropagation();
    entry.close();
  } else if (event.key === 'Tab') {
    const elements = focusable(entry.node);
    const index = elements.indexOf(document.activeElement as HTMLElement);
    const next = event.shiftKey ? (index <= 0 ? elements.at(-1) : undefined) :
      (index < 0 || index === elements.length - 1 ? elements[0] : undefined);
    if (next || !elements.length) {
      event.preventDefault();
      (next ?? entry.node).focus();
    }
  }
}

function handleFocusin(event: FocusEvent) {
  const entry = topDialog();
  if (entry && event.target instanceof Node && !entry.node.contains(event.target)) {
    focusInitial(entry.node);
  }
}

/** Keeps keyboard and assistive-technology interaction within the topmost overlay. */
export function useDialogFocus(open: boolean, onClose: () => void) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef(onClose);
  useEffect(() => { closeRef.current = onClose; }, [onClose]);

  useEffect(() => {
    const node = dialogRef.current;
    if (!open || !node) return;
    const entry: DialogEntry = {
      node,
      opener: document.activeElement instanceof HTMLElement ? document.activeElement : null,
      close: () => closeRef.current(),
    };
    dialogs.push(entry);
    synchronizeInert();
    if (dialogs.length === 1) {
      document.addEventListener('keydown', handleKeydown, true);
      document.addEventListener('focusin', handleFocusin, true);
    }
    focusInitial(node);
    const observer = new MutationObserver(() => {
      if (topDialog() === entry && !node.contains(document.activeElement)) focusInitial(node);
    });
    observer.observe(node, { childList: true, subtree: true });

    return () => {
      observer.disconnect();
      const wasTop = topDialog() === entry;
      const index = dialogs.indexOf(entry);
      if (index >= 0) dialogs.splice(index, 1);
      synchronizeInert();
      if (!dialogs.length) {
        document.removeEventListener('keydown', handleKeydown, true);
        document.removeEventListener('focusin', handleFocusin, true);
      }
      if (!wasTop) return;
      const parent = topDialog();
      if (entry.opener && canFocus(entry.opener) && (!parent || parent.node.contains(entry.opener))) {
        entry.opener.focus({ preventScroll: true });
      } else if (parent) {
        focusInitial(parent.node);
      }
    };
  }, [open]);
  return dialogRef;
}