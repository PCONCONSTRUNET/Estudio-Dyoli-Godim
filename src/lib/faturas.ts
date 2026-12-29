export interface PagamentoHistoricoRow {
  valor_delta: number | string;
  created_at: string;
  acao?: string | null;
}

/**
 * Distribui o valor atualmente pago entre os pagamentos do histórico, cada um na
 * sua data. Nunca soma mais que o valor pago atual (o histórico pode conter
 * pagamentos já estornados). O que não estiver no histórico volta em `restante`.
 */
export function distribuirPagamentos(valorPagoAtual: number, historico: PagamentoHistoricoRow[]) {
  let centavos = Math.round(valorPagoAtual * 100);
  const pagamentos: { valor: number; created_at: string }[] = [];
  const positivos = historico
    .filter((h) => Number(h.valor_delta) > 0 && h.acao !== "acrescimo")
    .sort((a, b) => a.created_at.localeCompare(b.created_at));
  for (const h of positivos) {
    if (centavos <= 0) break;
    const parte = Math.min(centavos, Math.round(Number(h.valor_delta) * 100));
    pagamentos.push({ valor: parte / 100, created_at: h.created_at });
    centavos -= parte;
  }
  return { pagamentos, restante: Math.max(0, centavos) / 100 };
}
