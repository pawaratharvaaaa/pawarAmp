import React, { useEffect, useRef } from "react";

interface ModalDialogProps {
  open: boolean;
  onClose: () => void;
  ariaLabel: string;
  children: React.ReactNode;
  className?: string;
}

/**
 * Native <dialog> modal using showModal(), closedby="any" light-dismiss,
 * and pointerdown/pointerup fallback when HTMLDialogElement.closedBy is unsupported.
 */
export const ModalDialog: React.FC<ModalDialogProps> = ({
  open,
  onClose,
  ariaLabel,
  children,
  className = "w-full max-w-md rounded-2xl bg-[#141720] border border-white/12 p-5 shadow-2xl text-white",
}) => {
  const ref = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const dlg = ref.current;
    if (!dlg) return;
    if (open && !dlg.open) {
      dlg.showModal();
    } else if (!open && dlg.open) {
      dlg.close();
    }
  }, [open]);

  useEffect(() => {
    const dlg = ref.current;
    if (!dlg) return;

    const handleClose = () => {
      dlg.returnValue = "";
      onClose();
    };
    dlg.addEventListener("close", handleClose);

    // Fallback light-dismiss when closedby="any" is unavailable
    let cleanupFallback: (() => void) | undefined;
    if (!("closedBy" in HTMLDialogElement.prototype)) {
      let pressedOutside = false;
      const isOutside = (e: PointerEvent) => {
        const r = dlg.getBoundingClientRect();
        return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
      };
      const onDown = (e: PointerEvent) => {
        pressedOutside = isOutside(e);
      };
      const onUp = (e: PointerEvent) => {
        if (pressedOutside && isOutside(e)) dlg.close();
      };
      dlg.addEventListener("pointerdown", onDown);
      dlg.addEventListener("pointerup", onUp);
      cleanupFallback = () => {
        dlg.removeEventListener("pointerdown", onDown);
        dlg.removeEventListener("pointerup", onUp);
      };
    }

    return () => {
      dlg.removeEventListener("close", handleClose);
      cleanupFallback?.();
    };
  }, [onClose]);

  if (!open) return null;

  return (
    <dialog
      ref={ref}
      aria-label={ariaLabel}
      {...({ closedby: "any" } as Record<string, string>)}
      className={`m-auto bg-transparent p-0 border-0 backdrop:bg-black/70 backdrop:backdrop-blur-sm max-w-[94vw] ${className}`}
    >
      {children}
    </dialog>
  );
};
