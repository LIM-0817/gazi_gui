import React, { useEffect, useId, useMemo, useState } from 'react';

const MERMAID_BASE_SCALE = 0.88;
const MERMAID_MAX_DISPLAY_WIDTH_PX = 560;
const MERMAID_FONT_FAMILY =
  '"Pretendard", -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif';

let mermaidLoaderPromise: Promise<typeof import('mermaid').default> | null = null;

function loadMermaid() {
  if (!mermaidLoaderPromise) {
    mermaidLoaderPromise = import('mermaid').then((mod) => mod.default);
  }
  return mermaidLoaderPromise;
}

function scaleMermaidSvgMarkup(rawSvg: string): string {
  if (/max-width:\s*[0-9.]+px/i.test(rawSvg)) {
    return rawSvg.replace(/max-width:\s*([0-9.]+)px/i, (_m, rawWidth) => {
      const scaled = Math.round(Number(rawWidth) * MERMAID_BASE_SCALE);
      const nextPx = Math.min(scaled, MERMAID_MAX_DISPLAY_WIDTH_PX);
      return Number.isFinite(nextPx) && nextPx > 0 ? `max-width: ${nextPx}px` : _m;
    });
  }
  return rawSvg;
}

export const MermaidDiagramBlock: React.FC<{ code: string }> = ({ code }) => {
  const reactId = useId().replace(/[^a-zA-Z0-9]/g, '');
  const [svgMarkup, setSvgMarkup] = useState<string | null>(null);
  const [showRawFallback, setShowRawFallback] = useState(false);
  const [isDark, setIsDark] = useState<boolean>(() =>
    typeof document !== 'undefined'
      ? document.documentElement.classList.contains('dark')
      : false
  );

  useEffect(() => {
    if (typeof document === 'undefined' || typeof MutationObserver === 'undefined') return;
    const obs = new MutationObserver(() => {
      setIsDark(document.documentElement.classList.contains('dark'));
    });
    obs.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['class'],
    });
    return () => obs.disconnect();
  }, []);

  useEffect(() => {
    const trimmed = code.trim();
    if (!trimmed || typeof window === 'undefined') return;

    let cancelled = false;
    let fallbackTimer: number | undefined;

    const timer = window.setTimeout(async () => {
      try {
        const mermaid = await loadMermaid();
        if (cancelled) return;

        const themeVariables = isDark
          ? {
              darkMode: true,
              fontFamily: MERMAID_FONT_FAMILY,
              fontSize: '13px',
              background: '#121215',
              primaryColor: '#162a20',
              primaryBorderColor: '#47a76f',
              primaryTextColor: '#f4f4f5',
              nodeTextColor: '#f4f4f5',
              secondaryColor: '#211c34',
              secondaryBorderColor: '#856be0',
              secondaryTextColor: '#f4f4f5',
              tertiaryColor: '#181724',
              tertiaryBorderColor: '#56478c',
              tertiaryTextColor: '#e4e4e7',
              clusterBkg: '#181724',
              clusterBorder: '#56478c',
              lineColor: '#8e92a8',
              textColor: '#f4f4f5',
              edgeLabelBackground: '#191922',
              noteBkgColor: '#211c34',
              noteBorderColor: '#856be0',
              noteTextColor: '#f4f4f5',
              pie1: '#234a35',
              pie2: '#372b5c',
              pie3: '#1f3f52',
              pie4: '#2d5c43',
              pie5: '#483875',
              cScale0: '#162a20',
              cScale1: '#211c34',
              cScale2: '#182633',
            }
          : {
              darkMode: false,
              fontFamily: MERMAID_FONT_FAMILY,
              fontSize: '13px',
              background: '#ffffff',
              primaryColor: '#edfbf2',
              primaryBorderColor: '#82d9a5',
              primaryTextColor: '#18181b',
              nodeTextColor: '#18181b',
              secondaryColor: '#f4f0ff',
              secondaryBorderColor: '#c3b0fb',
              secondaryTextColor: '#18181b',
              tertiaryColor: '#f7f5ff',
              tertiaryBorderColor: '#d2c6fa',
              tertiaryTextColor: '#27272a',
              clusterBkg: '#f8f7ff',
              clusterBorder: '#d2c6fa',
              lineColor: '#85889e',
              textColor: '#18181b',
              edgeLabelBackground: '#faf9ff',
              noteBkgColor: '#f4f0ff',
              noteBorderColor: '#c3b0fb',
              noteTextColor: '#18181b',
              pie1: '#c6f4d7',
              pie2: '#dfd5fe',
              pie3: '#c8eafb',
              pie4: '#def8e7',
              pie5: '#ede7ff',
              cScale0: '#edfbf2',
              cScale1: '#f4f0ff',
              cScale2: '#eef8fd',
            };

        mermaid.initialize({
          startOnLoad: false,
          securityLevel: 'stricter',
          suppressErrorRendering: true,
          theme: 'base',
          fontSize: 13,
          fontFamily: MERMAID_FONT_FAMILY,
          themeVariables,
          flowchart: {
            minNodeWidth: 46,
            nodeSpacing: 26,
            rankSpacing: 32,
            diagramPadding: 6,
            padding: 8,
            useMaxWidth: true,
          },
          sequence: {
            width: 132,
            height: 38,
            boxMargin: 6,
            messageMargin: 28,
            useMaxWidth: true,
          },
        });

        const uniqueId = `gazi_mmd_${reactId}_${Date.now().toString(36)}`;
        const { svg } = await mermaid.render(uniqueId, trimmed);
        if (cancelled) return;
        setSvgMarkup(svg);
        setShowRawFallback(false);
      } catch {
        if (!cancelled) {
          fallbackTimer = window.setTimeout(() => {
            if (!cancelled) setShowRawFallback(true);
          }, 650);
        }
      }
    }, 75);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      if (fallbackTimer !== undefined) window.clearTimeout(fallbackTimer);
    };
  }, [code, isDark, reactId]);

  const displaySvg = useMemo(
    () => (svgMarkup ? scaleMermaidSvgMarkup(svgMarkup) : null),
    [svgMarkup]
  );

  if (!displaySvg && showRawFallback) {
    return (
      <div data-mermaid-diagram="true">
        <pre>
          <code className="language-mermaid">{code}</code>
        </pre>
      </div>
    );
  }

  return (
    <div
      className="my-4 overflow-x-auto flex justify-center items-center select-none"
      data-mermaid-diagram="true"
    >
      {displaySvg && (
        <div
          className="mermaid-svg-container w-full flex justify-center [&>svg]:max-w-full [&>svg]:h-auto"
          // Safe: generated locally by Mermaid in `securityLevel: 'stricter'`
          dangerouslySetInnerHTML={{ __html: displaySvg }}
        />
      )}
    </div>
  );
};
