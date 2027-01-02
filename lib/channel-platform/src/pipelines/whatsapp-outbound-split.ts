export const WHATSAPP_TEXT_LIMIT = 4096;

function partHeader(index: number, total: number, text: string): string {
  if (/[\u0600-\u06FF]/.test(text)) return `الجزء ${index} من ${total}`;
  if (/[äöüß]/i.test(text) || /\b(und|bitte|speisekarte)\b/i.test(text)) return `Teil ${index}/${total}`;
  return `Part ${index}/${total}`;
}

/** Split a long WhatsApp reply into consecutive texts that each fit the 4096-character limit. */
export function splitWhatsAppOutboundText(text: string, limit = WHATSAPP_TEXT_LIMIT): string[] {
  const source = text.trim();
  if (!source) return [];
  const numbered = source.split(/\n\n(?=(?:الجزء \d+ من \d+|Part \d+\/\d+|Teil \d+\/\d+)\n)/);
  if (numbered.length > 1) {
    return numbered.map((part) => part.trim()).filter(Boolean);
  }
  if (source.length <= limit) return [source];

  const headerReserve = 24;
  const bodyLimit = Math.max(32, limit - headerReserve);
  const rawParts: string[] = [];
  let remaining = source;
  while (remaining.length > 0) {
    if (remaining.length <= bodyLimit) {
      rawParts.push(remaining);
      break;
    }
    const window = remaining.slice(0, bodyLimit);
    const breakAt = Math.max(window.lastIndexOf("\n\n"), window.lastIndexOf("\n"), window.lastIndexOf(" "));
    const cut = breakAt >= Math.floor(bodyLimit * 0.5) ? breakAt : bodyLimit;
    rawParts.push(remaining.slice(0, cut).trim());
    remaining = remaining.slice(cut).trim();
  }
  return rawParts.map((part, index) => `${partHeader(index + 1, rawParts.length, source)}\n${part}`);
}
