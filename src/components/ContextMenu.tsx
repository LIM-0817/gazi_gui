import React, { useEffect, useRef } from 'react';

export interface ContextMenuItem {
  id: string;
  label: string;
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

  const menuWidth = 196;
  const approxHeight = items.length * 36 + 16;
  const clampedX = Math.max(8, Math.min(x, window.innerWidth - menuWidth - 12));
  const clampedY = Math.max(8, Math.min(y, window.innerHeight - approxHeight - 12));

  return (
    <div
      ref={menuRef}
      role="menu"
      style={{ left: `${clampedX}px`, top: `${clampedY}px`, width: `${menuWidth}px` }}
      onContextMenu={(e) => e.preventDefault()}
      className="fixed z-[70] rounded-menu bg-surface border border-sage-hairline shadow-lg py-1.5 flex flex-col select-none"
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
            onClick={() => {
              if (item.disabled) return;
              onClose();
              item.onClick();
            }}
            className={`w-full px-3.5 py-2 flex items-center gap-2.5 text-left text-[13px] transition-colors disabled:opacity-35 disabled:cursor-not-allowed ${
              item.danger
                ? 'text-danger hover:bg-danger-surface'
                : item.muted
                ? 'text-muted hover:bg-sage-surface hover:text-ink'
                : 'text-ink hover:bg-accent-tint'
            }`}
          >
            {item.icon && <span className="shrink-0 flex items-center">{item.icon}</span>}
            <span className="truncate">{item.label}</span>
          </button>
        </React.Fragment>
      ))}
    </div>
  );
};
