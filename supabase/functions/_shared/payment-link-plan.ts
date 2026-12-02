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
 * Planeja o abatimento em cascata de um pagamento via link sobre os débitos pendentes da cliente,
 * ordenando da menor fatura em aberto para a maior (mesmo critério do PagamentosTab).
 * Qualquer valor restante além das pendências (ou quando não há pendências) vira saldoExcedente.
 */
export function planPaymentLinkAmortization(
  paidAmount: number,
  pendingItems: PendingInvoiceInput[],
): AmortizationPlan {
  const totalPago = roundCurrency2(Math.max(0, Number(paidAmount) || 0));
  if (totalPago <= 0.01) {
    return { allocations: [], valorAbatido: 0, saldoExcedente: 0 };
  }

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
    .filter((item) => item.restante > 0.01)
    .sort((a, b) => {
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
