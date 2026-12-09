export interface PendingInvoiceInput {
  id: string;
  tipo: "agendamento" | "venda";
  servico: string;
  data: string;
  valorTotal: number;
  valorPagoDb: number;
  valorDescontoCredito: number;
}

export interface PlannedAllocation {
  id: string;
  tipo: "agendamento" | "venda";
  servico: string;
  valorTotal: number;
  valorPagoAntesDb: number;
  valorDescontoCredito: number;
  restanteAntes: number;
  aPagar: number;
  novoValorPagoDb: number;
  quitada: boolean;
}

export interface AmortizationPlan {
  allocations: PlannedAllocation[];
  valorAbatido: number;
  saldoExcedente: number;
}

export const roundCurrency2 = (n: number): number =>
  Math.round((Number(n) + Number.EPSILON) * 100) / 100;

/**
 * Normaliza o tipo de pagamento retornado pela API do Mercado Pago para os
 * valores usados em PagamentosTab e CaixaTab ("pix" | "cartao" | "boleto" | "mercadopago").
 */
export function normalizeMpPaymentMethod(
  paymentTypeId?: string | null,
  paymentMethodId?: string | null,
): "pix" | "cartao" | "boleto" | "mercadopago" {
  const type = (paymentTypeId || "").toLowerCase().trim();
  const method = (paymentMethodId || "").toLowerCase().trim();
  if (type === "pix" || method === "pix" || type === "bank_transfer") return "pix";
  if (
    type === "credit_card" ||
    type === "debit_card" ||
    type === "prepaid_card" ||
    method.includes("visa") ||
    method.includes("master") ||
    method.includes("elo") ||
    method.includes("hiper") ||
    method.includes("amex")
  ) {
    return "cartao";
  }
  if (type === "ticket" || type === "atm" || method.includes("bol")) return "boleto";
  return "mercadopago";
}

/**
 * Planeja o abatimento em cascata de um pagamento via link sobre os débitos pendentes da cliente:
 * 1) Se `targetInvoiceIds` for informado (modo "Por Fatura"), restringe o pagamento exclusivamente às faturas escolhidas (da mais antiga para a mais recente).
 * 2) No modo geral ("Todas"), se alguma pendência tiver exatamente o mesmo valor do pagamento (tolerância de R$ 0,01),
 *    prioriza quitar essa fatura (escolhendo a data mais recente primeiro, ex.: o atendimento do dia).
 * 3) Caso contrário (ex.: pagamento parcial de dívidas acumuladas), abate da menor pendência
 *    em aberto para a maior (mesmo critério do PagamentosTab).
 * Qualquer valor restante além das pendências elegíveis vira saldoExcedente.
 */
export function planPaymentLinkAmortization(
  paidAmount: number,
  pendingItems: PendingInvoiceInput[],
  options?: { targetAgendamentoId?: string | null; targetInvoiceIds?: string[] | null },
): AmortizationPlan {
  const totalPago = roundCurrency2(Math.max(0, Number(paidAmount) || 0));
  if (totalPago <= 0.01) {
    return { allocations: [], valorAbatido: 0, saldoExcedente: 0 };
  }

  const targetId = options?.targetAgendamentoId || null;
  const targetIds = Array.isArray(options?.targetInvoiceIds)
    ? options!.targetInvoiceIds.map((x) => String(x)).filter(Boolean)
    : [];
  const hasSpecificTargets = targetIds.length > 0;
  const targetSet = hasSpecificTargets ? new Set(targetIds) : null;

  const elegiveis = pendingItems
    .map((item) => {
      const total = roundCurrency2(Math.max(0, Number(item.valorTotal) || 0));
      const pagoDb = roundCurrency2(Math.max(0, Number(item.valorPagoDb) || 0));
      const descCred = roundCurrency2(Math.max(0, Number(item.valorDescontoCredito) || 0));
      const restante = roundCurrency2(Math.max(0, total - pagoDb - descCred));
      return {
        ...item,
        valorTotal: total,
        valorPagoDb: pagoDb,
        valorDescontoCredito: descCred,
        restante,
      };
    })
    .filter((item) => item.restante > 0.01 && (!targetSet || targetSet.has(item.id)))
    .sort((a, b) => {
      if (hasSpecificTargets) {
        const dateCmp = (a.data || "").localeCompare(b.data || "");
        if (dateCmp !== 0) return dateCmp;
        if (a.restante !== b.restante) return a.restante - b.restante;
        return a.id.localeCompare(b.id);
      }

      if (targetId) {
        if (a.id === targetId && b.id !== targetId) return -1;
        if (b.id === targetId && a.id !== targetId) return 1;
      }

      const aExact = Math.abs(a.restante - totalPago) <= 0.01;
      const bExact = Math.abs(b.restante - totalPago) <= 0.01;
      if (aExact !== bExact) return aExact ? -1 : 1;
      if (aExact && bExact) {
        // Quando há duas faturas com o valor exato (ex: antiga e hoje), prioriza a mais recente (atendimento do dia)
        const newestFirst = (b.data || "").localeCompare(a.data || "");
        if (newestFirst !== 0) return newestFirst;
        return a.id.localeCompare(b.id);
      }

      if (a.restante !== b.restante) return a.restante - b.restante;
      const dateCmp = (a.data || "").localeCompare(b.data || "");
      if (dateCmp !== 0) return dateCmp;
      return a.id.localeCompare(b.id);
    });

  let saldo = totalPago;
  let valorAbatido = 0;
  const allocations: PlannedAllocation[] = [];

  for (const item of elegiveis) {
    if (saldo <= 0.01) break;
    const aPagar = roundCurrency2(Math.min(saldo, item.restante));
    if (aPagar <= 0.01) continue;

    const novoValorPagoDb = roundCurrency2(item.valorPagoDb + aPagar);
    const totalEfetivo = roundCurrency2(novoValorPagoDb + item.valorDescontoCredito);
    const quitada = totalEfetivo >= item.valorTotal - 0.01;

    allocations.push({
      id: item.id,
      tipo: item.tipo,
      servico: item.servico,
      valorTotal: item.valorTotal,
      valorPagoAntesDb: item.valorPagoDb,
      valorDescontoCredito: item.valorDescontoCredito,
      restanteAntes: item.restante,
      aPagar,
      novoValorPagoDb,
      quitada,
    });

    saldo = roundCurrency2(saldo - aPagar);
    valorAbatido = roundCurrency2(valorAbatido + aPagar);
  }

  const saldoExcedente = roundCurrency2(Math.max(0, totalPago - valorAbatido));
  return {
    allocations,
    valorAbatido,
    saldoExcedente: saldoExcedente > 0.01 ? saldoExcedente : 0,
  };
}

export interface PaymentConfirmedMessageInput {
  clienteNome: string;
  paidAmount: number;
  descricao?: string | null;
  metodoReal?: string | null;
  valorAbatido?: number;
  saldoExcedente?: number;
  isSinal?: boolean;
  template?: string | null;
}

const DEFAULT_PAGAMENTO_CONFIRMADO_TEMPLATE =
  "✅ Olá, {nome}! Seu pagamento de *{valor}* ({forma}) foi confirmado! ✨\n\n" +
  "📌 Referente a: *{descricao}*{detalhe}\n\n" +
  "Obrigada! Qualquer dúvida, é só me chamar por aqui. 💖\n" +
  "— *Estúdio Dyoli Godim*";

const FORMA_LABELS: Record<string, string> = {
  pix: "PIX",
  cartao: "Cartão",
  boleto: "Boleto",
  dinheiro: "Dinheiro",
  mercadopago: "Mercado Pago",
};

const SINAL_REGEX = /\b(sinal|reserva|entrada|adiantamento)\b/i;

export function buildPaymentConfirmedBotMessage(input: PaymentConfirmedMessageInput): string {
  const fullName = String(input.clienteNome || "cliente").trim();
  const primeiroNome = fullName.split(/\s+/)[0] || "cliente";
  const valorFmt = roundCurrency2(input.paidAmount || 0).toLocaleString("pt-BR", {
    style: "currency",
    currency: "BRL",
  });
  const descricaoLimpa = String(input.descricao || "Atendimento").trim() || "Atendimento";
  const metodoKey = String(input.metodoReal || "pix").toLowerCase().trim();
  const formaLabel = FORMA_LABELS[metodoKey] || "Mercado Pago";

  const isSinal = Boolean(input.isSinal) || SINAL_REGEX.test(descricaoLimpa);
  const valorAbatido = roundCurrency2(input.valorAbatido || 0);
  const saldoExcedente = roundCurrency2(input.saldoExcedente || 0);

  let tipoLabel = "Pagamento";
  let detalheTag = "";
  if (isSinal) {
    tipoLabel = "Sinal";
    detalheTag = input.isSinal
      ? " _(Sinal confirmado e adicionado à sua carteira)_"
      : " _(Sinal confirmado)_";
  } else if (valorAbatido > 0 && saldoExcedente <= 0.01) {
    tipoLabel = "Abatimento de pendência";
    detalheTag = " _(Abatido do seu saldo pendente)_";
  } else if (valorAbatido > 0 && saldoExcedente > 0.01) {
    tipoLabel = "Quitação de pendência";
    detalheTag = " _(Pendências quitadas)_";
  }

  const vars: Record<string, string> = {
    nome: primeiroNome,
    cliente: fullName || primeiroNome,
    valor: valorFmt,
    descricao: descricaoLimpa,
    servico: descricaoLimpa,
    forma: formaLabel,
    metodo: formaLabel,
    tipo: tipoLabel,
    detalhe: detalheTag,
  };

  const rawTemplate =
    typeof input.template === "string" && input.template.trim().length > 0
      ? input.template
      : DEFAULT_PAGAMENTO_CONFIRMADO_TEMPLATE;

  return rawTemplate
    .replace(/\{([a-zA-Z_]+)\}/g, (match, key) => {
      const k = String(key).toLowerCase();
      return vars[k] !== undefined ? vars[k] : match;
    })
    .replace(/\[([a-zA-Z_]+)\]/g, (match, key) => {
      const k = String(key).toLowerCase();
      return vars[k] !== undefined ? vars[k] : match;
    });
}
