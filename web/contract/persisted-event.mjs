const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { ignoreBOM: true });

// Mesmo formato para o sink JSONL e para replay do canal persistido.
export function serializePersistedEvent(event) {
  return JSON.stringify(event, (key, value) => {
    if (/^(authorization|password|secret|api[_-]?key|access[_-]?token)$/i.test(key)) return "[oculto]";
    if (typeof value !== "string" || value.length <= 512) return value;
    const bytes = encoder.encode(value);
    if (bytes.length <= 2048) return value;
    return `${decoder.decode(bytes.subarray(0, 2048))}… [${bytes.length} bytes no original]`;
  });
}
