/**
 * Continuous spring-damped elastic overscroll ("rubber-band suspension") for inner
 * scroll containers in Electron / Chromium, where native macOS rubber-banding only
 * attaches to the root viewport rather than inner `overflow-y: auto` panes.
 */

interface ScrollerPhysicsState {
  offset: number;
  velocity: number;
  rafId: number;
  lastTickTs: number;
  lastWheelTs: number;
}

const MAX_OVERSCROLL_PX = 68;
const SPRING_STIFFNESS = 210;
const SPRING_DAMPING = 27; // Near-critically damped for smooth return without wobble

function isVerticalScrollCandidate(el: HTMLElement): boolean {
  if (el.hasAttribute('data-no-elastic-scroll')) return false;
  if (el.getAttribute('data-elastic-scroll') === 'true') return true;
  const style = window.getComputedStyle(el);
  const overflowY = style.overflowY;
  if (overflowY !== 'auto' && overflowY !== 'scroll') return false;
  return el.scrollHeight > el.clientHeight + 1;
}

function findElasticScroller(start: EventTarget | null): HTMLElement | null {
  if (!(start instanceof HTMLElement)) return null;
  if (start.closest('.react-flow, textarea, [data-no-elastic-scroll]')) {
    return null;
  }
  let cur: HTMLElement | null = start;
  while (cur && cur !== document.body && cur !== document.documentElement) {
    // Skip horizontal code/table/equation containers unless they also vertically scroll
    if (
      cur.tagName === 'PRE' ||
      cur.classList.contains('markdown-table-wrap') ||
      cur.classList.contains('katex-display')
    ) {
      if (cur.scrollHeight <= cur.clientHeight + 1) {
        cur = cur.parentElement;
        continue;
      }
    }
    if (isVerticalScrollCandidate(cur)) {
      return cur;
    }
    cur = cur.parentElement;
  }
  return null;
}

function applyChildrenOffset(scroller: HTMLElement, offsetPx: number) {
  const children = scroller.children;
  const rounded = Math.abs(offsetPx) < 0.2 ? 0 : Math.round(offsetPx * 100) / 100;
  const transformValue = rounded === 0 ? '' : `translate3d(0, ${rounded}px, 0)`;
  for (let i = 0; i < children.length; i++) {
    const child = children[i];
    if (child instanceof HTMLElement) {
      child.style.transform = transformValue;
      child.style.willChange = rounded === 0 ? '' : 'transform';
    }
  }
}

export function installElasticOverscroll(): () => void {
  if (typeof window === 'undefined') return () => {};
  if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
    return () => {};
  }

  const states = new WeakMap<HTMLElement, ScrollerPhysicsState>();

  const ensureLoop = (scroller: HTMLElement, st: ScrollerPhysicsState) => {
    if (st.rafId !== 0) return;
    st.lastTickTs = performance.now();

    const step = (now: number) => {
      if (!scroller.isConnected) {
        st.offset = 0;
        st.velocity = 0;
        st.rafId = 0;
        return;
      }

      const dt = Math.min(0.032, Math.max(0.001, (now - st.lastTickTs) / 1000));
      st.lastTickTs = now;

      // Continuous spring-damper restoring force back to rest (offset = 0)
      const accel = -SPRING_STIFFNESS * st.offset - SPRING_DAMPING * st.velocity;
      st.velocity += accel * dt;
      st.offset += st.velocity * dt;

      if (st.offset > MAX_OVERSCROLL_PX) {
        st.offset = MAX_OVERSCROLL_PX;
        if (st.velocity > 0) st.velocity = 0;
      } else if (st.offset < -MAX_OVERSCROLL_PX) {
        st.offset = -MAX_OVERSCROLL_PX;
        if (st.velocity < 0) st.velocity = 0;
      }

      const idleMs = now - st.lastWheelTs;
      if (idleMs > 36 && Math.abs(st.offset) < 0.25 && Math.abs(st.velocity) < 3) {
        st.offset = 0;
        st.velocity = 0;
        st.rafId = 0;
        applyChildrenOffset(scroller, 0);
        return;
      }

      applyChildrenOffset(scroller, st.offset);
      st.rafId = window.requestAnimationFrame(step);
    };

    st.rafId = window.requestAnimationFrame(step);
  };

  const onWheel = (e: WheelEvent) => {
    if (e.ctrlKey || e.metaKey || e.defaultPrevented) return;
    if (Math.abs(e.deltaX) > Math.abs(e.deltaY)) return;

    const rawDy =
      e.deltaMode === 1 ? e.deltaY * 18 : e.deltaMode === 2 ? e.deltaY * 240 : e.deltaY;
    if (Math.abs(rawDy) < 0.4) return;

    const scroller = findElasticScroller(e.target);
    if (!scroller) return;

    let st = states.get(scroller);
    if (!st) {
      st = {
        offset: 0,
        velocity: 0,
        rafId: 0,
        lastTickTs: performance.now(),
        lastWheelTs: 0,
      };
      states.set(scroller, st);
    }

    // If currently stretched and the user scrolls back in the opposite direction,
    // unwind the stretch smoothly first before shifting native scrollTop.
    if (Math.abs(st.offset) > 0.6) {
      const unwindingTop = st.offset > 0 && rawDy > 0;
      const unwindingBottom = st.offset < 0 && rawDy < 0;
      if (unwindingTop || unwindingBottom) {
        e.preventDefault();
        st.lastWheelTs = performance.now();
        if (unwindingTop) {
          st.offset = Math.max(0, st.offset - rawDy * 0.55);
          if (st.velocity > 0) st.velocity *= 0.35;
        } else {
          st.offset = Math.min(0, st.offset - rawDy * 0.55);
          if (st.velocity < 0) st.velocity *= 0.35;
        }
        applyChildrenOffset(scroller, st.offset);
        ensureLoop(scroller, st);
        return;
      }
    }

    const maxScrollTop = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
    const atTop = scroller.scrollTop <= 0.5;
    const atBottom = scroller.scrollTop >= maxScrollTop - 1.5;

    const pushingPastTop = atTop && rawDy < 0;
    const pushingPastBottom = atBottom && rawDy > 0;
    if (!pushingPastTop && !pushingPastBottom) return;

    // Progressive rubber-band resistance: stiffer as offset approaches MAX_OVERSCROLL_PX
    const stretchRatio = Math.abs(st.offset) / 34;
    const resistance = 1 / (1 + stretchRatio * stretchRatio * 0.85 + stretchRatio * 0.75);
    const clampedDy = Math.max(-110, Math.min(110, rawDy));

    st.lastWheelTs = performance.now();
    // Immediate tactile displacement + velocity impulse for smooth trackpad & wheel suspension
    st.offset += -clampedDy * 0.22 * resistance;
    st.velocity += -clampedDy * 8.5 * resistance;
    st.velocity = Math.max(-960, Math.min(960, st.velocity));
    st.offset = Math.max(-MAX_OVERSCROLL_PX, Math.min(MAX_OVERSCROLL_PX, st.offset));

    applyChildrenOffset(scroller, st.offset);
    ensureLoop(scroller, st);
  };

  window.addEventListener('wheel', onWheel, { passive: false });
  return () => {
    window.removeEventListener('wheel', onWheel);
  };
}
