/**
 * Utilitários compartilhados de telefone / WhatsApp com suporte completo a:
 * - Celular brasileiro (11 ou 13 dígitos com 55)
 * - Telefone residencial / fixo brasileiro (10 ou 12 dígitos com 55, iniciando em 2-5)
 * - Números internacionais (E.164 com +DDI ou 00DDI, ex: +45 176 23141791, +1 305 555 1234)
 */

interface ParsedPhone {
  digits: string;
  hasPlus: boolean;
  hasDoubleZero: boolean;
  explicitInternational: boolean;
}

export function parsePhonePrefix(raw?: string | null): ParsedPhone {
  const trimmed = (raw || "").trim();
  const hasPlus = trimmed.startsWith("+");
  const hasDoubleZero = !hasPlus && /^00\D*\d/.test(trimmed);
  let digits = trimmed.replace(/\D/g, "");

  if (hasDoubleZero) {
    digits = digits.replace(/^00+/, "");
  } else if (!hasPlus) {
    // Trunk prefix brasileiro (ex: 048999991234 -> 48999991234)
    digits = digits.replace(/^0+/, "");
  }

  // Corrige zero de tronco após 55 (ex: +55 048 99999-1234 -> 5548999991234)
  if (digits.startsWith("550") && (digits.length === 13 || digits.length === 14)) {
    digits = `55${digits.slice(3)}`;
  }

  return {
    digits,
    hasPlus,
    hasDoubleZero,
    explicitInternational: hasPlus || hasDoubleZero,
  };
}

/**
 * Normaliza para envio na API do WhatsApp / wa.me (apenas dígitos com DDI, sem "+").
 * - Brasileiros sem DDI (10 dígitos fixo/residencial ou 11 dígitos móvel) recebem prefixo 55.
 * - Números internacionais com + / 00 (exceto +55) ou >= 12 dígitos preservam seu DDI original.
 */
export function normalizeWhatsappNumber(raw?: string | null): string {
  const { digits, explicitInternational } = parsePhonePrefix(raw);
  if (!digits) return "";

  if (explicitInternational && !digits.startsWith("55")) {
    return digits;
  }

  if (!explicitInternational && (digits.length === 10 || digits.length === 11)) {
    return `55${digits}`;
  }

  return digits;
}

/**
 * Normaliza para persistência no banco/cadastro:
 * - Mantém "+" para números internacionais não-brasileiros para nunca perder a origem do DDI
 *   (crucial principalmente para países com 8-11 dígitos totais, como +1 EUA ou +45 Dinamarca).
 * - Para números brasileiros (com ou sem 55), mantém dígitos limpos.
 */
export function sanitizeWhatsappForStorage(raw?: string | null): string {
  const { digits, explicitInternational } = parsePhonePrefix(raw);
  if (!digits) return "";

  const isForeign =
    (explicitInternational && !digits.startsWith("55")) ||
    (digits.length >= 12 && !digits.startsWith("55"));

  return isForeign ? `+${digits}` : digits;
}

/**
 * Verifica se o número normalizado está dentro do padrão E.164 (8-15 dígitos para
 * DDI explícito internacional; 10-15 dígitos para números sem prefixo internacional).
 */
export function isValidWhatsappNumber(raw?: string | null): boolean {
  const { digits, explicitInternational } = parsePhonePrefix(raw);
  const normalized = normalizeWhatsappNumber(raw);
  if (!normalized) return false;

  if (explicitInternational && !digits.startsWith("55")) {
    return normalized.length >= 8 && normalized.length <= 15;
  }

  return normalized.length >= 10 && normalized.length <= 15;
}

/**
 * Máscara progressiva para campos de formulário:
 * - Digitação normal (sem +/00): formata fixo (XX) XXXX-XXXX ou celular (XX) XXXXX-XXXX.
 * - Começando com + ou 00 (internacional): permite até 15 dígitos com espaços sem truncar em 11.
 * - Colagem de número >= 12 dígitos sem +: formata +55 (...) ou +DDI....
 */
export function formatWhatsappInput(raw: string): string {
  const value = raw || "";
  const trimmed = value.trimStart();

  if (trimmed.startsWith("+")) {
    const body = trimmed.slice(1);
    const digitsOnly = body.replace(/\D/g, "").slice(0, 15);
    if (!digitsOnly) return "+";

    if (digitsOnly.startsWith("55") && digitsOnly.length > 4) {
      const nat = digitsOnly.slice(2, 13);
      if (nat.length <= 6) return `+55 (${nat.slice(0, 2)}) ${nat.slice(2)}`;
      if (nat.length <= 10) return `+55 (${nat.slice(0, 2)}) ${nat.slice(2, 6)}-${nat.slice(6)}`;
      return `+55 (${nat.slice(0, 2)}) ${nat.slice(2, 7)}-${nat.slice(7)}`;
    }

    // Mantém os espaços naturais digitados pelo usuário (ex: "+45 176 23141791") limitando a 15 dígitos
    let kept = "";
    let digitCount = 0;
    for (const ch of body) {
      if (/\d/.test(ch)) {
        if (digitCount >= 15) break;
        kept += ch;
        digitCount++;
      } else if ((ch === " " || ch === "-") && kept && !kept.endsWith(" ")) {
        kept += ch;
      }
    }
    return `+${kept}`;
  }

  if (/^00/.test(trimmed)) {
    const after00 = trimmed.replace(/^00+/, "");
    const digits = after00.replace(/\D/g, "").slice(0, 15);
    if (!digits) return "00";
    return formatWhatsappInput(`+${after00}`);
  }

  const digits = value.replace(/\D/g, "").slice(0, 15);
  if (digits.length > 11) {
    if (digits.startsWith("55")) {
      const nat = digits.slice(2, 13);
      if (nat.length <= 10) return `+55 (${nat.slice(0, 2)}) ${nat.slice(2, 6)}-${nat.slice(6)}`;
      return `+55 (${nat.slice(0, 2)}) ${nat.slice(2, 7)}-${nat.slice(7)}`;
    }
    return `+${digits}`;
  }

  if (digits.length <= 2) return digits;
  if (digits.length <= 6) return `(${digits.slice(0, 2)}) ${digits.slice(2)}`;
  if (digits.length <= 10) return `(${digits.slice(0, 2)}) ${digits.slice(2, 6)}-${digits.slice(6)}`;
  return `(${digits.slice(0, 2)}) ${digits.slice(2, 7)}-${digits.slice(7)}`;
}

/**
 * Formatação limpa para exibição em listas, cards e preenchimento de campos.
 */
export function formatWhatsappDisplay(raw?: string | null): string {
  const text = (raw || "").trim();
  if (!text) return "";

  const { digits, explicitInternational } = parsePhonePrefix(text);
  if (!digits) return text;

  const isForeign =
    (explicitInternational && !digits.startsWith("55")) ||
    (digits.length >= 12 && !digits.startsWith("55"));

  if (isForeign) {
    // Se já veio com espaçamento legível e "+" (ex: "+45 176 23141791"), mantém visual amigável
    if (text.startsWith("+") && /[\s-]/.test(text)) {
      return text;
    }
    return `+${digits}`;
  }

  let national = digits;
  if ((national.length === 12 || national.length === 13) && national.startsWith("55")) {
    national = national.slice(2);
  }

  if (national.length === 11) {
    return `(${national.slice(0, 2)}) ${national.slice(2, 7)}-${national.slice(7)}`;
  }
  if (national.length === 10) {
    return `(${national.slice(0, 2)}) ${national.slice(2, 6)}-${national.slice(6)}`;
  }

  return text || digits;
}

export function sameWhatsappNumber(a?: string | null, b?: string | null): boolean {
  const na = normalizeWhatsappNumber(a);
  const nb = normalizeWhatsappNumber(b);
  return Boolean(na && nb && na === nb);
}
