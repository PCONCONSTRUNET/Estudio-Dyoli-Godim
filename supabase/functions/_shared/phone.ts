/**
 * Normalização universal de WhatsApp/telefone para as Edge Functions:
 * - Celular BR (11 ou 13 dígitos com 55)
 * - Residencial / Fixo BR (10 ou 12 dígitos com 55, iniciando em 2-5, sem injetar 9)
 * - Internacional E.164 com + / 00 ou >= 12 dígitos (ex: +45 176 23141791 -> 4517623141791)
 */

export function parsePhonePrefix(raw?: string | null): {
  digits: string;
  hasPlus: boolean;
  hasDoubleZero: boolean;
  explicitInternational: boolean;
} {
  const trimmed = (raw || "").trim();
  const hasPlus = trimmed.startsWith("+");
  const hasDoubleZero = !hasPlus && /^00\D*\d/.test(trimmed);
  let digits = trimmed.replace(/\D/g, "");

  if (hasDoubleZero) {
    digits = digits.replace(/^00+/, "");
  } else if (!hasPlus) {
    digits = digits.replace(/^0+/, "");
  }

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

/** Retorna apenas dígitos E.164 (sem "+") prontos para enviar ao webhook da VPS do WhatsApp */
export function normalizeWhatsappForApi(raw?: string | null): string {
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

/** Mantém "+" em números internacionais não-55 ao persistir no banco para preservar o DDI */
export function sanitizeWhatsappStorage(raw?: string | null): string {
  const { digits, explicitInternational } = parsePhonePrefix(raw);
  if (!digits) return "";

  const isForeign =
    (explicitInternational && !digits.startsWith("55")) ||
    (digits.length >= 12 && !digits.startsWith("55"));

  return isForeign ? `+${digits}` : digits;
}

export function isValidWhatsappForApi(rawOrDigits?: string | null): boolean {
  const { digits, explicitInternational } = parsePhonePrefix(rawOrDigits);
  const normalized = normalizeWhatsappForApi(rawOrDigits);
  if (!normalized) return false;

  if (explicitInternational && !digits.startsWith("55")) {
    return normalized.length >= 8 && normalized.length <= 15;
  }
  return normalized.length >= 10 && normalized.length <= 15;
}
