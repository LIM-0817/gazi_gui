function redactSensitiveText(input) {
  let text = typeof input === 'string'
    ? input
    : input instanceof Error
    ? input.message || String(input)
    : String(input ?? '');
  if (!text) return '';

  text = text.replace(
    /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|$)/g,
    '[REDACTED PRIVATE KEY]'
  );
  text = text.replace(
    /Authorization\s*:\s*(?:Bearer|Basic|Token)\s+[^\s"',;\r\n]+/gi,
    'Authorization: Bearer [REDACTED]'
  );
  text = text.replace(
    /Authorization\s*:\s*(?!\[REDACTED\]|(?:Bearer|Basic|Token)\s+\[REDACTED\])[^\s"',;\r\n]+/gi,
    'Authorization: [REDACTED]'
  );
  text = text.replace(
    /(?:x-api-key|x-goog-api-key|api[_-]?key)\s*[:=]\s*['"]?[^\s"',;\r\n]+['"]?/gi,
    'API Key: [REDACTED]'
  );
  text = text.replace(
    /(?:oauth[_-]?token|access[_-]?token|refresh[_-]?token|id[_-]?token|auth[_-]?token|token)\s*[:=]\s*['"]?[A-Za-z0-9._~+/=-]{6,}['"]?/gi,
    'Token: [REDACTED]'
  );
  text = text.replace(
    /([a-z][a-z0-9+.-]*:\/\/)([^/\s:@]+:[^/\s@]+@)/gi,
    '$1[REDACTED]@'
  );
  text = text.replace(/\bsk-(?:proj-|ant-|live-|test-)?[A-Za-z0-9_-]{10,}\b/g, '[REDACTED]');
  text = text.replace(/\bAIza[0-9A-Za-z_-]{16,}\b/g, '[REDACTED]');
  text = text.replace(/\b(?:gh[pousr]_[A-Za-z0-9]{16,}|AKIA[0-9A-Z]{16})\b/g, '[REDACTED]');

  return text;
}

module.exports = { redactSensitiveText };
