export interface AllowedMethods {
  pix: boolean;
  cartao: boolean;
  boleto: boolean;
}

export const SITE_PUBLIC_URL = "https://www.estudiodyoligodim.com.br";

export function buildCustomPaymentLinkUrl(linkId: string, baseUrl = SITE_PUBLIC_URL): string {
  const cleanBase = baseUrl.replace(/\/+$/, "");
  return `${cleanBase}/pagar/${linkId}`;
}

export function resolveAllowedMethods(
  link: {
    allowed_methods?: Partial<AllowedMethods> | null;
    preference_id?: string | null;
  },
  gateway?: Partial<AllowedMethods> | null,
): AllowedMethods {
  let base: AllowedMethods = { pix: true, cartao: true, boleto: false };

  if (link?.allowed_methods && typeof link.allowed_methods === "object") {
    base = {
      pix: link.allowed_methods.pix !== false,
      cartao: link.allowed_methods.cartao !== false,
      boleto: Boolean(link.allowed_methods.boleto),
    };
  } else if (typeof link?.preference_id === "string" && link.preference_id.startsWith("transparent:")) {
    const tokens = new Set(
      link.preference_id
        .replace(/^transparent:/, "")
        .split("|")[0]
        .split(",")
        .map((s) => s.trim().toLowerCase())
        .filter(Boolean),
    );
    base = {
      pix: tokens.has("pix"),
      cartao: tokens.has("cartao"),
      boleto: tokens.has("boleto"),
    };
  }

  if (gateway) {
    return {
      pix: base.pix && gateway.pix !== false,
      cartao: base.cartao && gateway.cartao !== false,
      boleto: base.boleto && gateway.boleto !== false,
    };
  }

  return base;
}

export function isValidCpfDigits(raw: string): boolean {
  const digits = (raw || "").replace(/\D/g, "");
  if (digits.length !== 11 || /^(\d)\1{10}$/.test(digits)) return false;

  let sum = 0;
  for (let i = 0; i < 9; i++) {
    sum += Number(digits[i]) * (10 - i);
  }
  let check1 = (sum * 10) % 11;
  if (check1 === 10) check1 = 0;
  if (check1 !== Number(digits[9])) return false;

  sum = 0;
  for (let i = 0; i < 10; i++) {
    sum += Number(digits[i]) * (11 - i);
  }
  let check2 = (sum * 10) % 11;
  if (check2 === 10) check2 = 0;
  return check2 === Number(digits[10]);
}

const MP_STATUS_MESSAGES: Record<string, string> = {
  accredited: "Pagamento aprovado!",
  pending_contingency: "Pagamento em processamento pelo banco. Aguarde alguns instantes.",
  pending_review_manual: "Pagamento em análise pelo Mercado Pago.",
  cc_rejected_bad_filled_card_number: "Número do cartão inválido. Confira os dígitos e tente novamente.",
  cc_rejected_bad_filled_date: "Data de validade do cartão incorreta.",
  cc_rejected_bad_filled_other: "Dados do cartão inválidos. Revise as informações.",
  cc_rejected_bad_filled_security_code: "Código de segurança (CVV) inválido.",
  cc_rejected_blacklist: "Não foi possível processar com este cartão. Tente outro cartão ou PIX.",
  cc_rejected_call_for_authorize: "Pagamento não autorizado. Ligue para a operadora do cartão ou tente via PIX.",
  cc_rejected_card_disabled: "Cartão bloqueado ou ainda não desbloqueado para compras.",
  cc_rejected_card_error: "Não foi possível processar seu cartão. Tente novamente ou use PIX.",
  cc_rejected_duplicated_payment: "Pagamento duplicado detectado. Se você já tentou há instantes, aguarde a confirmação.",
  cc_rejected_high_risk: "Pagamento recusado por segurança antifraude. Recomendamos pagar via PIX.",
  cc_rejected_insufficient_amount: "Saldo ou limite insuficiente no cartão.",
  cc_rejected_invalid_installments: "O cartão não aceita a quantidade de parcelas escolhida.",
  cc_rejected_max_attempts: "Limite de tentativas atingido para este cartão. Use outro cartão ou PIX.",
  cc_rejected_other_reason: "Pagamento recusado pela operadora do cartão. Tente outro cartão ou PIX.",
};

export function translateMpStatusDetail(statusDetail?: string | null): string {
  if (!statusDetail) return "Não foi possível concluir o pagamento. Tente novamente ou use PIX.";
  return MP_STATUS_MESSAGES[statusDetail] || `Pagamento não aprovado (${statusDetail}). Tente outro meio.`;
}
