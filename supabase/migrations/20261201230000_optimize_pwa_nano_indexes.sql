-- Índices complementares para evitar sort em disco (work_mem = 1MB no Nano)
-- e full-scans nas consultas do CaixaTab e FinanceiroTab

CREATE INDEX IF NOT EXISTS idx_caixa_movimentacoes_ocorrido_em
  ON public.caixa_movimentacoes(ocorrido_em DESC);

CREATE INDEX IF NOT EXISTS idx_despesas_tipo_pago
  ON public.despesas(tipo, pago);

CREATE INDEX IF NOT EXISTS idx_vendas_data_venda
  ON public.vendas(data_venda DESC);
