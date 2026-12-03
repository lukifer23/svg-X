import { useEffect, useEffectEvent, useRef, type ReactNode } from "react";

interface ModalFrameProps {
  label: string;
  onClose: () => void;
  panelClassName?: string;
  overlayClassName?: string;
  children: ReactNode;
}

const focusableSelector =
  'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])';

export default function ModalFrame({
  label,
  onClose,
  panelClassName = "",
  overlayClassName = "",
  children,
}: ModalFrameProps) {
  const panelRef = useRef<HTMLDivElement>(null);
  const close = useEffectEvent(onClose);

  useEffect(() => {
    const previous =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    const focusable = () =>
      Array.from(
        panelRef.current?.querySelectorAll<HTMLElement>(focusableSelector) ??
          [],
      );
    const initialFocus = panelRef.current?.querySelector<HTMLElement>(
      "[data-initial-focus]",
    );
    (initialFocus ?? focusable()[0])?.focus();
    const keydown = (event: KeyboardEvent) => {
      const activeDialog = document.activeElement?.closest('[role="dialog"]');
      if (
        event.defaultPrevented ||
        (activeDialog && activeDialog !== panelRef.current)
      )
        return;
      if (event.key === "Escape") {
        event.preventDefault();
        close();
        return;
      }
      if (event.key !== "Tab") return;
      const elements = focusable();
      if (elements.length === 0) return;
      const first = elements[0];
      const last = elements[elements.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", keydown);
    return () => {
      document.removeEventListener("keydown", keydown);
      previous?.focus();
    };
  }, []);

  return (
    <div
      className={`fixed inset-0 bg-black/30 backdrop-blur-sm flex items-center justify-center z-50 p-4 animate-fade-in ${overlayClassName}`}
    >
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-label={label}
        className={panelClassName}
      >
        {children}
      </div>
    </div>
  );
}
