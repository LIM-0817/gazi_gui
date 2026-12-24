import type React from 'react';

/**
 * macOS / Windows 한글(IME) 조합 중 Enter 입력 시
 * 마지막 음절(예: "몇시야" -> "야")이 분리되어 두 번 전송되는 현상을 방지합니다.
 */
export function isIMEComposing(e: React.KeyboardEvent): boolean {
  return Boolean(e.nativeEvent.isComposing) || e.nativeEvent.keyCode === 229;
}
