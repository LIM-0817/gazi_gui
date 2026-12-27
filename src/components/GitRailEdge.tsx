import React, { memo } from 'react';
import { type EdgeProps } from '@xyflow/react';

export interface GitRailEdgeData extends Record<string, unknown> {
  kind: 'rail' | 'fork' | 'merge';
  branchThreadId: string;
  stroke: string;
  isActive: boolean;
  isHoveredBranch: boolean;
  isDimmed: boolean;
  isDashed?: boolean;
  laneOffset?: number;
  onHoverEnter?: (threadId: string) => void;
  onHoverLeave?: (threadId: string) => void;
  onSelectBranch?: (threadId: string) => void;
}

/**
 * 행(Row) 사이 빈 공간(Gutter)을 통해 겹침 없이 분기(├─╮) 및 병합(╰─╯)하며,
 * 선(Edge) 자체에 마우스를 올려도 해당 브랜치와 상위 계보가 선명하게 강조됩니다.
 */
export const GitRailEdge: React.FC<EdgeProps> = memo(
  ({ sourceX, sourceY, targetX, targetY, data }) => {
    const d = (data ?? {}) as GitRailEdgeData;
    const stroke = d.stroke || '#38b865';
    const r = 14;
    const laneJitter = (d.laneOffset ?? 0) * 4;

    let path = '';

    if (Math.abs(sourceX - targetX) < 2) {
      path = `M ${sourceX} ${sourceY} L ${targetX} ${targetY}`;
    } else if (d.kind === 'merge') {
      const dir = targetX > sourceX ? 1 : -1;
      const gutterY = Math.max(sourceY + 24, targetY - 48 + laneJitter);
      const safeR = Math.min(
        r,
        Math.abs(targetX - sourceX) / 2,
        Math.max(2, (gutterY - sourceY) / 2),
        Math.max(2, (targetY - gutterY) / 2)
      );

      path = [
        `M ${sourceX} ${sourceY}`,
        `L ${sourceX} ${gutterY - safeR}`,
        `Q ${sourceX} ${gutterY} ${sourceX + dir * safeR} ${gutterY}`,
        `L ${targetX - dir * safeR} ${gutterY}`,
        `Q ${targetX} ${gutterY} ${targetX} ${gutterY + safeR}`,
        `L ${targetX} ${targetY}`,
      ].join(' ');
    } else {
      const dir = targetX > sourceX ? 1 : -1;
      const gutterY = Math.min(targetY - 24, sourceY + 48 + laneJitter);
      const safeR = Math.min(
        r,
        Math.abs(targetX - sourceX) / 2,
        Math.max(2, (gutterY - sourceY) / 2),
        Math.max(2, (targetY - gutterY) / 2)
      );

      path = [
        `M ${sourceX} ${sourceY}`,
        `L ${sourceX} ${gutterY - safeR}`,
        `Q ${sourceX} ${gutterY} ${sourceX + dir * safeR} ${gutterY}`,
        `L ${targetX - dir * safeR} ${gutterY}`,
        `Q ${targetX} ${gutterY} ${targetX} ${gutterY + safeR}`,
        `L ${targetX} ${targetY}`,
      ].join(' ');
    }

    const strokeWidth = d.isHoveredBranch ? 3.8 : d.isActive ? 3.4 : 2.6;
    const opacity = d.isDimmed ? 0.18 : d.isHoveredBranch || d.isActive ? 1 : 0.72;
    const dashArray = d.kind === 'merge' || d.isDashed ? '6 5' : undefined;

    return (
      <g
        onMouseEnter={() => d.onHoverEnter?.(d.branchThreadId)}
        onMouseLeave={() => d.onHoverLeave?.(d.branchThreadId)}
        onClick={(e) => {
          e.stopPropagation();
          d.onSelectBranch?.(d.branchThreadId);
        }}
        className="cursor-pointer"
      >
        {/* 선에 마우스를 쉽게 올릴 수 있도록 투명한 넓은 히트 영역 제공 */}
        <path
          d={path}
          fill="none"
          stroke="transparent"
          strokeWidth={18}
          style={{ pointerEvents: 'stroke' }}
        />
        <path
          d={path}
          fill="none"
          stroke={stroke}
          strokeWidth={strokeWidth}
          strokeOpacity={opacity}
          strokeDasharray={dashArray}
          strokeLinecap="round"
          strokeLinejoin="round"
          style={{
            pointerEvents: 'none',
            transition: 'stroke-width 120ms ease, stroke-opacity 120ms ease',
          }}
        />
      </g>
    );
  }
);
GitRailEdge.displayName = 'GitRailEdge';
