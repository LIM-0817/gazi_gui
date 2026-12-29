import { useEffect, useRef } from 'react';
import type React from 'react';

/**
 * Guards modal backdrop dismissal against:
 * 1. Trackpad double-tap / double-click on a trigger button outside the centered modal card
 *    where the 2nd click lands on the newly-mounted backdrop milliseconds after opening.
 * 2. Text-selection drags starting inside an input/textarea and releasing on the backdrop.
 */
export function useSafeBackdropClose(
  isOpen: boolean,
  onClose: () => void,
  openGraceMs = 360
) {
  const openedAtRef = useRef<number>(0);
  const pointerDownOnBackdropRef = useRef<boolean>(false);

  useEffect(() => {
    if (isOpen) {
      openedAtRef.current = performance.now();
      pointerDownOnBackdropRef.current = false;
    }
  }, [isOpen]);

  const onMouseDown = (e: React.MouseEvent<HTMLDivElement>) => {
    const elapsed = performance.now() - openedAtRef.current;
    pointerDownOnBackdropRef.current =
      e.target === e.currentTarget && elapsed >= openGraceMs;
  };

  const onClick = (e: React.MouseEvent<HTMLDivElement>) => {
    const shouldClose =
      pointerDownOnBackdropRef.current &&
      e.target === e.currentTarget &&
      performance.now() - openedAtRef.current >= openGraceMs;
    pointerDownOnBackdropRef.current = false;
    if (shouldClose) {
      onClose();
    }
  };

  return { onMouseDown, onClick };
}
