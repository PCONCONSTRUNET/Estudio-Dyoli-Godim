/**
 * Data de corte das correções do Financeiro/Caixa (00:00 de Brasília).
 * A pedido do estúdio, os números anteriores ficam como já eram exibidos e as
 * regras corrigidas valem somente daqui em diante.
 */
export const CORTE_CORRECAO_DATA = "2026-12-29";
export const CORTE_CORRECAO_ISO = "2026-12-29T03:00:00.000Z";

export interface PagamentoHistoricoRow {
  valor_delta: number | string;
  created_at: string;
  acao?: string | null;
}

/**
 * Distribui o valor pago atual pelas datas dos pagamentos feitos após o corte.
 * O que já estava pago antes fica num bloco só (`anterior`), na data do último
 * pagamento antigo, para não mover valores de meses já fechados.
 */
export function distribuirPagamentos(
  valorPagoAtual: number,
  historico: PagamentoHistoricoRow[],
  corteISO = CORTE_CORRECAO_ISO,
) {
  const cents = (v: number | string) => Math.round(Number(v) * 100);
  const corte = Date.parse(corteISO);
  const rows = historico
    .filter((h) => h.acao !== "acrescimo")
    .sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at));
  const novos = rows.filter((h) => Date.parse(h.created_at) >= corte);
  const antigos = rows.filter((h) => Date.parse(h.created_at) < corte && cents(h.valor_delta) > 0);

  const total = Math.max(0, cents(valorPagoAtual));
  const saldoNovos = novos.reduce((s, h) => s + cents(h.valor_delta), 0);
  const anterior = Math.min(total, Math.max(0, total - saldoNovos));

  let restante = total - anterior;
  const pagamentos: { valor: number; created_at: string }[] = [];
  for (const h of novos) {
    const parte = Math.min(restante, cents(h.valor_delta));
    if (parte <= 0) continue;
    pagamentos.push({ valor: parte / 100, created_at: h.created_at });
    restante -= parte;
  }
  return {
    pagamentos,
    anterior: anterior / 100,
    dataAnterior: antigos[antigos.length - 1]?.created_at ?? null,
    temNovos: novos.length > 0,
  };
}
