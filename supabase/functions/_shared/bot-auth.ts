import { parsePhonePrefix } from "./phone.ts";

// Shared helper for chatbot endpoints
export const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type, x-bot-secret",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

export function checkBotAuth(req: Request): Response | null {
  const expected = Deno.env.get("BOT_API_SECRET");
  if (!expected) {
    return new Response(
      JSON.stringify({ error: "BOT_API_SECRET not configured" }),
      { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } }
    );
  }
  const provided = req.headers.get("x-bot-secret");
  if (provided !== expected) {
    return new Response(
      JSON.stringify({ error: "Unauthorized: invalid x-bot-secret header" }),
      { status: 401, headers: { ...corsHeaders, "Content-Type": "application/json" } }
    );
  }
  return null;
}

export function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

// Normaliza telefone WhatsApp:
// - Internacional explícito (+DDI / 00DDI não-55, ou >=12 dígitos não-55): preserva DDI original sem injetar 55.
// - Residencial / Fixo BR (10 dígitos ou 12 com 55, dígito assinante 2..5): mantém 12 dígitos (55 + DDD + 8 dígitos) sem injetar 9.
// - Celular BR (11 dígitos ou 13 com 55; legado 8 dígitos iniciando em 6..9): normaliza para 13 dígitos (55 + DDD + 9 + 8 dígitos).
export function normalizeWhatsapp(input: string): string {
  const { digits, explicitInternational } = parsePhonePrefix(input);
  if (!digits) return "";

  // Número internacional não-brasileiro explícito (ex: +45 176 23141791, +1 305 555 1234)
  if (explicitInternational && !digits.startsWith("55")) {
    return digits;
  }

  // Número já canônico celular BR: 13 dígitos começando com 55
  if (digits.length === 13 && digits.startsWith("55")) {
    return digits;
  }

  // 12 dígitos começando com 55: residencial/fixo BR (2-5) OU celular antigo sem o 9 (6-9)
  if (digits.length === 12 && digits.startsWith("55")) {
    const ddd = digits.slice(2, 4);
    const rest = digits.slice(4); // 8 dígitos
    if (/^[2-5]/.test(rest)) {
      return digits; // Mantém fixo/residencial intacto
    }
    return `55${ddd}9${rest}`;
  }

  // >= 12 dígitos sem 55 (número internacional salvo sem "+")
  if (digits.length >= 12 && !digits.startsWith("55")) {
    return digits;
  }

  // 11 dígitos sem prefixo internacional: celular BR (DDD + 9 + 8)
  if (digits.length === 11) {
    return `55${digits}`;
  }

  // 10 dígitos sem prefixo internacional: residencial/fixo BR (2-5) OU celular antigo sem 9 (6-9)
  if (digits.length === 10) {
    const ddd = digits.slice(0, 2);
    const rest = digits.slice(2);
    if (/^[2-5]/.test(rest)) {
      return `55${digits}`; // Residencial/fixo -> 55 + DDD + 8 dígitos (sem injetar 9)
    }
    return `55${ddd}9${rest}`;
  }

  // Qualquer outro formato (ex: internacional curto com + já tratado acima)
  return digits;
}

// Backwards-compatible alias (some files imported the camelCase variant)
export const normalizeWhatsApp = normalizeWhatsapp;

// Generate a synthetic email from a WhatsApp number: "<digits>@gmail.com"
export function whatsappToEmail(whatsapp: string): string {
  const digits = normalizeWhatsapp(whatsapp);
  return `${digits}@gmail.com`;
}

export const DEFAULT_BOT_PASSWORD = "123123";

// Build all legacy variations so we find profiles saved with or without 55, 9, or +
export function whatsappVariations(canonical: string): string[] {
  const clean = canonical.replace(/^\+/, "");
  const set = new Set<string>([clean, `+${clean}`]);
  if (clean.length === 13 && clean.startsWith("55")) {
    const ddd = clean.slice(2, 4);
    const after9 = clean.slice(5); // 8 digits after the leading 9
    set.add(clean.slice(2)); // 11 digits: DDD + 9 + 8
    set.add(`${ddd}${after9}`); // 10 digits: DDD + 8 (no 9)
    set.add(`55${ddd}${after9}`); // 12 digits: 55 + DDD + 8 (no 9)
  } else if (clean.length === 12 && clean.startsWith("55")) {
    set.add(clean.slice(2)); // 10 digits: DDD + 8 (residencial)
  }
  return Array.from(set);
}
