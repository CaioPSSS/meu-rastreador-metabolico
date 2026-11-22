'use client';

import { useEffect, useRef, useSyncExternalStore, ReactNode } from 'react';
import { createPortal } from 'react-dom';

interface ModalPortalProps {
  children: ReactNode;
  isOpen: boolean;
  onClose?: () => void;
  ariaLabel?: string;
}

const emptySubscribe = () => () => {};

// Pilha global de modais abertos (garante lock de scroll seguro e Escape apenas no topo — AUD-P1-27)
let openModalCount = 0;
let savedBodyOverflow = '';
const escapeHandlers: Array<() => void> = [];

const FOCUSABLE_SELECTOR =
  'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';

export default function ModalPortal({
  children,
  isOpen,
  onClose,
  ariaLabel = 'Janela de diálogo',
}: ModalPortalProps) {
  const mounted = useSyncExternalStore(
    emptySubscribe,
    () => true,
    () => false,
  );
  const containerRef = useRef<HTMLDivElement | null>(null);
  const onCloseRef = useRef(onClose);

  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    if (!isOpen) return;

    const previouslyFocused = document.activeElement as HTMLElement | null;

    if (openModalCount === 0) {
      savedBodyOverflow = document.body.style.overflow;
      document.body.style.overflow = 'hidden';
    }
    openModalCount += 1;

    const handleEscape = () => {
      onCloseRef.current?.();
    };
    escapeHandlers.push(handleEscape);

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        const topHandler = escapeHandlers[escapeHandlers.length - 1];
        if (topHandler === handleEscape && onCloseRef.current) {
          event.stopPropagation();
          handleEscape();
        }
        return;
      }

      if (event.key === 'Tab' && containerRef.current) {
        const focusables = Array.from(
          containerRef.current.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR),
        ).filter((el) => el.offsetParent !== null);

        if (focusables.length === 0) return;

        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        const active = document.activeElement;

        if (event.shiftKey) {
          if (active === first || !containerRef.current.contains(active)) {
            event.preventDefault();
            last.focus();
          }
        } else if (active === last || !containerRef.current.contains(active)) {
          event.preventDefault();
          first.focus();
        }
      }
    };

    document.addEventListener('keydown', handleKeyDown);

    // Move foco para dentro do diálogo caso ainda esteja fora
    const focusTimer = window.setTimeout(() => {
      if (
        containerRef.current &&
        !containerRef.current.contains(document.activeElement)
      ) {
        const firstFocusable = containerRef.current.querySelector<HTMLElement>(FOCUSABLE_SELECTOR);
        if (firstFocusable) {
          firstFocusable.focus({ preventScroll: true });
        } else {
          containerRef.current.focus({ preventScroll: true });
        }
      }
    }, 0);

    return () => {
      window.clearTimeout(focusTimer);
      document.removeEventListener('keydown', handleKeyDown);

      const idx = escapeHandlers.lastIndexOf(handleEscape);
      if (idx !== -1) escapeHandlers.splice(idx, 1);

      openModalCount = Math.max(0, openModalCount - 1);
      if (openModalCount === 0) {
        document.body.style.overflow = savedBodyOverflow;
      }

      if (previouslyFocused && typeof previouslyFocused.focus === 'function') {
        previouslyFocused.focus({ preventScroll: true });
      }
    };
  }, [isOpen]);

  if (!mounted || !isOpen) return null;

  return createPortal(
    <div
      ref={containerRef}
      role="dialog"
      aria-modal="true"
      aria-label={ariaLabel}
      tabIndex={-1}
      className="outline-none"
    >
      {children}
    </div>,
    document.body,
  );
}
