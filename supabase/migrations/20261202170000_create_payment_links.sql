-- Tabela para links de pagamento avulsos/de cobrança gerados pelo Painel Admin (Mercado Pago Checkout Pro)
CREATE TABLE IF NOT EXISTS public.payment_links (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NULL,
  cliente_nome TEXT NOT NULL,
  whatsapp TEXT NOT NULL DEFAULT '',
  descricao TEXT NOT NULL DEFAULT 'Atendimento',
  valor NUMERIC(10,2) NOT NULL CHECK (valor > 0),
  status TEXT NOT NULL DEFAULT 'pendente' CHECK (status IN ('pendente', 'processando', 'pago', 'cancelado', 'expirado')),
  gateway TEXT NOT NULL DEFAULT 'mercadopago',
  preference_id TEXT NULL,
  init_point TEXT NULL,
  payment_id TEXT NULL,
  forma_pagamento TEXT NULL,
  valor_abatido NUMERIC(10,2) NOT NULL DEFAULT 0,
  valor_excedente NUMERIC(10,2) NOT NULL DEFAULT 0,
  faturas_abatidas JSONB NOT NULL DEFAULT '[]'::jsonb,
  paid_at TIMESTAMPTZ NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_payment_links_created_at
  ON public.payment_links(created_at DESC);

CREATE INDEX IF NOT EXISTS idx_payment_links_status
  ON public.payment_links(status);

CREATE INDEX IF NOT EXISTS idx_payment_links_user_id
  ON public.payment_links(user_id)
  WHERE user_id IS NOT NULL;

ALTER TABLE public.payment_links ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Admin anon read payment_links" ON public.payment_links;
CREATE POLICY "Admin anon read payment_links"
  ON public.payment_links FOR SELECT
  TO anon, authenticated
  USING (true);

DROP POLICY IF EXISTS "Admin anon insert payment_links" ON public.payment_links;
CREATE POLICY "Admin anon insert payment_links"
  ON public.payment_links FOR INSERT
  TO anon, authenticated
  WITH CHECK (true);

DROP POLICY IF EXISTS "Admin anon update payment_links" ON public.payment_links;
CREATE POLICY "Admin anon update payment_links"
  ON public.payment_links FOR UPDATE
  TO anon, authenticated
  USING (true)
  WITH CHECK (true);

DROP POLICY IF EXISTS "Admin anon delete payment_links" ON public.payment_links;
CREATE POLICY "Admin anon delete payment_links"
  ON public.payment_links FOR DELETE
  TO anon, authenticated
  USING (true);
