import React, { useId } from 'react';
import type { LLMProvider } from '../types';

interface ModelBrandIconProps {
  provider: LLMProvider;
  modelId: string;
  className?: string;
}

type BrandFamily =
  | 'qwen'
  | 'gemini'
  | 'gemma'
  | 'claude'
  | 'openai'
  | 'llama'
  | 'deepseek'
  | 'mistral'
  | 'grok'
  | 'phi'
  | 'exaone'
  | 'demo'
  | 'generic';

function detectBrandFamily(provider: LLMProvider, modelId: string): BrandFamily {
  if (provider === 'demo') return 'demo';
  const id = (modelId || '').toLowerCase();

  if (id.includes('qwen') || id.includes('qwq')) return 'qwen';
  if (id.includes('deepseek')) return 'deepseek';
  if (id.includes('llama') || id.includes('meta-')) return 'llama';
  if (id.includes('gemini')) return 'gemini';
  if (id.includes('gemma')) return 'gemma';
  if (id.includes('claude')) return 'claude';
  if (
    id.includes('mistral') ||
    id.includes('mixtral') ||
    id.includes('codestral') ||
    id.includes('pixtral') ||
    id.includes('ministral')
  ) {
    return 'mistral';
  }
  if (id.includes('grok')) return 'grok';
  if (id.includes('phi-') || id.startsWith('phi')) return 'phi';
  if (id.includes('exaone')) return 'exaone';
  if (
    id.startsWith('gpt-') ||
    id.startsWith('chatgpt-') ||
    /^o[134]($|-)/.test(id) ||
    id.includes('openai/')
  ) {
    return 'openai';
  }

  if (provider === 'anthropic' || provider === 'claude-cli') return 'claude';
  if (provider === 'gemini' || provider === 'agy-cli') return 'gemini';
  if (provider === 'openai' || provider === 'codex-cli') return 'openai';
  return 'generic';
}

export const SquadRobotsIcon: React.FC<{ className?: string }> = ({
  className = 'w-[19px] h-[19px] shrink-0',
}) => (
  <svg
    viewBox="0.8 3.6 22.4 17.6"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.75"
    strokeLinecap="round"
    strokeLinejoin="round"
    className={className}
    aria-hidden="true"
    data-squad-robots-icon="true"
  >
    {/* Left robot head (peeking behind center) */}
    <path d="M7 11.2V9.8A1.8 1.8 0 0 0 5.2 8H3.8A1.8 1.8 0 0 0 2 9.8v4.1a1.8 1.8 0 0 0 1.8 1.8H7" />
    <path d="M4.5 8V6.1" />
    <circle cx="4.5" cy="11.9" r="0.85" fill="currentColor" stroke="none" />

    {/* Right robot head (peeking behind center) */}
    <path d="M17 11.2V9.8A1.8 1.8 0 0 1 18.8 8h1.4A1.8 1.8 0 0 1 22 9.8v4.1a1.8 1.8 0 0 1-1.8 1.8H17" />
    <path d="M19.5 8V6.1" />
    <circle cx="19.5" cy="11.9" r="0.85" fill="currentColor" stroke="none" />

    {/* Center foreground robot head */}
    <rect x="7" y="10.2" width="10" height="8.8" rx="2.5" />
    <path d="M12 10.2V7.2" />
    <circle cx="12" cy="6.2" r="0.95" fill="currentColor" stroke="none" />
    <circle cx="10.2" cy="14.6" r="0.95" fill="currentColor" stroke="none" />
    <circle cx="13.8" cy="14.6" r="0.95" fill="currentColor" stroke="none" />
  </svg>
);

export const GaziForkIcon: React.FC<{ className?: string }> = ({
  className = 'w-3.5 h-3.5 shrink-0',
}) => {
  const uid = useId().replace(/:/g, '');
  return (
    <svg viewBox="140 140 744 744" fill="none" className={className} aria-hidden="true">
      <defs>
        <linearGradient
          id={`gazi_fork_${uid}`}
          x1="280"
          y1="210"
          x2="744"
          y2="820"
          gradientUnits="userSpaceOnUse"
        >
          <stop offset="0%" stopColor="#34BC68" />
          <stop offset="48%" stopColor="#48A0CE" />
          <stop offset="100%" stopColor="#916CF6" />
        </linearGradient>
      </defs>
      <g
        stroke={`url(#gazi_fork_${uid})`}
        strokeWidth="118"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <path d="M512 272V448" />
        <path d="M512 448C512 572 328 572 328 690V756" />
        <path d="M512 448C512 572 696 572 696 690V756" />
      </g>
    </svg>
  );
};

export const ModelBrandIcon: React.FC<ModelBrandIconProps> = ({
  provider,
  modelId,
  className = 'w-3.5 h-3.5 shrink-0',
}) => {
  const uid = useId().replace(/:/g, '');
  const brand = detectBrandFamily(provider, modelId);

  switch (brand) {
    case 'qwen':
      return (
        <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
          <defs>
            <linearGradient id={`qwen_${uid}`} x1="3" y1="3" x2="21" y2="21" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor="#615CED" />
              <stop offset="100%" stopColor="#8B5CF6" />
            </linearGradient>
          </defs>
          <path
            d="M12 2.2L15.1 6.7L20.5 6.9L17.9 11.7L20.5 16.5L15.1 16.7L12 21.2L8.9 16.7L3.5 16.5L6.1 11.7L3.5 6.9L8.9 6.7L12 2.2Z"
            fill={`url(#qwen_${uid})`}
          />
          <circle cx="12" cy="11.7" r="3" fill="#FFFFFF" />
        </svg>
      );

    case 'gemini':
      return (
        <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
          <defs>
            <linearGradient id={`gem_${uid}`} x1="2" y1="2" x2="22" y2="22" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor="#4285F4" />
              <stop offset="55%" stopColor="#8E75FF" />
              <stop offset="100%" stopColor="#D96570" />
            </linearGradient>
          </defs>
          <path
            d="M12 2C12.8 7.6 16.4 11.2 22 12C16.4 12.8 12.8 16.4 12 22C11.2 16.4 7.6 12.8 2 12C7.6 11.2 11.2 7.6 12 2Z"
            fill={`url(#gem_${uid})`}
          />
        </svg>
      );

    case 'gemma':
      return (
        <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
          <defs>
            <linearGradient id={`gemma_${uid}`} x1="3" y1="3" x2="21" y2="21" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor="#4285F4" />
              <stop offset="100%" stopColor="#34A853" />
            </linearGradient>
          </defs>
          <path
            d="M12 2.5L20 12L12 21.5L4 12L12 2.5Z"
            fill={`url(#gemma_${uid})`}
          />
          <path d="M12 6.8L15.8 12L12 17.2L8.2 12L12 6.8Z" fill="#FFFFFF" fillOpacity="0.32" />
        </svg>
      );

    case 'claude':
      return (
        <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
          <path
            d="M12 2.5V21.5M2.5 12H21.5M5.28 5.28L18.72 18.72M18.72 5.28L5.28 18.72"
            stroke="#D97757"
            strokeWidth="2.4"
            strokeLinecap="round"
          />
        </svg>
      );

    case 'openai':
      return (
        <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
          <g stroke="#10A37F" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
            <path d="M12 3.2A4.4 4.4 0 0 1 16.2 6.3L16.2 11.2" />
            <path d="M19.6 7.6A4.4 4.4 0 0 1 18.9 12.8L14.7 15.2" />
            <path d="M19.6 16.4A4.4 4.4 0 0 1 14.8 18.4L10.6 16" />
            <path d="M12 20.8A4.4 4.4 0 0 1 7.8 17.7L7.8 12.8" />
            <path d="M4.4 16.4A4.4 4.4 0 0 1 5.1 11.2L9.3 8.8" />
            <path d="M4.4 7.6A4.4 4.4 0 0 1 9.2 5.6L13.4 8" />
          </g>
        </svg>
      );

    case 'llama':
      return (
        <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
          <path
            d="M6.4 16.8C4 16.8 2.6 14.9 2.6 12.4C2.6 9.6 4.5 7.2 6.9 7.2C8.9 7.2 10.3 8.8 12 11.4C13.7 8.8 15.1 7.2 17.1 7.2C19.5 7.2 21.4 9.6 21.4 12.4C21.4 14.9 20 16.8 17.6 16.8C15.7 16.8 14.3 15.4 12.7 13L12 11.9L11.3 13C9.7 15.4 8.3 16.8 6.4 16.8Z"
            stroke="#0668E1"
            strokeWidth="2.3"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      );

    case 'deepseek':
      return (
        <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
          <path
            d="M19.8 11.4C19.1 7.7 15.9 5.3 12 5.3C7.9 5.3 4.8 8.3 4.8 12.2C4.8 16.2 8 18.8 12.3 18.8C15.5 18.8 18.1 17.3 19.4 14.9C17.8 15.5 16.2 15.2 15.2 14.2C16.8 13.7 18.5 12.8 19.8 11.4Z"
            fill="#4D6BFE"
          />
          <circle cx="10.2" cy="11.2" r="1.35" fill="#FFFFFF" />
        </svg>
      );

    case 'mistral':
      return (
        <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
          <rect x="3" y="4" width="4" height="4" rx="0.6" fill="#FACC15" />
          <rect x="17" y="4" width="4" height="4" rx="0.6" fill="#FACC15" />
          <rect x="3" y="8" width="8" height="4" rx="0.6" fill="#FB923C" />
          <rect x="13" y="8" width="8" height="4" rx="0.6" fill="#FB923C" />
          <rect x="3" y="12" width="18" height="4" rx="0.6" fill="#F97316" />
          <rect x="3" y="16" width="4" height="4" rx="0.6" fill="#EA580C" />
          <rect x="10" y="16" width="4" height="4" rx="0.6" fill="#EA580C" />
          <rect x="17" y="16" width="4" height="4" rx="0.6" fill="#EA580C" />
        </svg>
      );

    case 'grok':
      return (
        <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
          <circle cx="12" cy="12" r="7.5" stroke="currentColor" strokeWidth="2.2" />
          <path d="M7.5 16.5L18.5 5.5" stroke="currentColor" strokeWidth="2.3" strokeLinecap="round" />
        </svg>
      );

    case 'phi':
      return (
        <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
          <rect x="3.5" y="3.5" width="7.5" height="7.5" rx="1.2" fill="#F25022" />
          <rect x="13" y="3.5" width="7.5" height="7.5" rx="1.2" fill="#7FBA00" />
          <rect x="3.5" y="13" width="7.5" height="7.5" rx="1.2" fill="#00A4EF" />
          <rect x="13" y="13" width="7.5" height="7.5" rx="1.2" fill="#FFB900" />
        </svg>
      );

    case 'exaone':
      return (
        <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
          <circle cx="12" cy="12" r="8.5" fill="#A50034" />
          <path
            d="M8.8 8.5H15.2M8.8 12H14.2M8.8 15.5H15.2"
            stroke="#FFFFFF"
            strokeWidth="2.1"
            strokeLinecap="round"
          />
        </svg>
      );

    case 'demo':
      return <GaziForkIcon className={className} />;

    default:
      return (
        <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
          <rect x="5" y="5" width="14" height="14" rx="3.5" stroke="currentColor" strokeWidth="2" />
          <circle cx="12" cy="12" r="2.2" fill="currentColor" />
        </svg>
      );
  }
};
