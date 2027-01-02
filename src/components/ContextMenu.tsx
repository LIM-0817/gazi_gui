import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';

export interface ContextMenuItem {
  id: string;
  label: string;
  sublabel?: string;
  icon?: React.ReactNode;
  danger?: boolean;
  muted?: boolean;
  disabled?: boolean;
  dividerBefore?: boolean;
  onClick: () => void;
}

interface ContextMenuProps {
  x: number;
  y: number;
  items: ContextMenuItem[];
  onClose: () => void;
}

export const ContextMenu: React.FC<ContextMenuProps> = ({ x, y, items, onClose }) => {
  const menuRef = useRef<HTMLDivElement | null>(null);
  const [pos, setPos] = useState<{ left: number; top: number }>({
    left: Math.max(8, x),
    top: Math.max(8, y),
  });

  useLayoutEffect(() => {
    const el = menuRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const clampedX = Math.max(8, Math.min(x, window.innerWidth - rect.width - 12));
    const clampedY = Math.max(8, Math.min(y, window.innerHeight - rect.height - 12));
    setPos((prev) =>
      prev.left === clampedX && prev.top === clampedY
        ? prev
        : { left: clampedX, top: clampedY }
    );
  }, [x, y, items.length]);

  useEffect(() => {
    const handlePointerDown = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        onClose();
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      }
    };
    const handleScrollOrResize = () => onClose();

    window.addEventListener('mousedown', handlePointerDown);
    window.addEventListener('keydown', handleKeyDown, true);
    window.addEventListener('resize', handleScrollOrResize);
    return () => {
      window.removeEventListener('mousedown', handlePointerDown);
      window.removeEventListener('keydown', handleKeyDown, true);
      window.removeEventListener('resize', handleScrollOrResize);
    };
  }, [onClose]);

  return (
    <div
      ref={menuRef}
      role="menu"
      style={{ left: `${pos.left}px`, top: `${pos.top}px` }}
      onContextMenu={(e) => e.preventDefault()}
      className="fixed z-[70] min-w-[208px] max-w-[368px] w-max rounded-menu bg-surface border border-sage-hairline shadow-lg py-1.5 flex flex-col select-none"
    >
      {items.map((item) => (
        <React.Fragment key={item.id}>
          {item.dividerBefore && (
            <div className="my-1 border-t border-sage-hairline-light" role="separator" />
          )}
          <button
            type="button"
            role="menuitem"
            disabled={item.disabled}
            title={item.sublabel ? `${item.label} (${item.sublabel})` : item.label}
            onClick={() => {
              if (item.disabled) return;
              onClose();
              item.onClick();
            }}
            className={`w-full px-3.5 py-2 flex items-center justify-between gap-3 text-left text-[13px] transition-colors disabled:opacity-35 disabled:cursor-not-allowed ${
              item.danger
                ? 'text-danger hover:bg-danger-surface'
                : item.muted
                ? 'text-muted hover:bg-sage-surface hover:text-ink'
                : 'text-ink hover:bg-accent-tint'
            }`}
          >
            <span className="flex items-center gap-2.5 min-w-0">
              {item.icon && <span className="shrink-0 flex items-center">{item.icon}</span>}
              <span className="truncate">{item.label}</span>
            </span>
            {item.sublabel && (
              <span className="text-[11.5px] font-normal text-muted shrink-0 max-w-[140px] truncate">
                {item.sublabel}
              </span>
            )}
          </button>
        </React.Fragment>
      ))}
    </div>
  );
};
