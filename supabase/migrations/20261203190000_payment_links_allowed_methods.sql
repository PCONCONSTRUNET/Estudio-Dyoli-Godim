-- Armazena os meios habilitados para cada link de pagamento personalizado (/pagar/:id)
ALTER TABLE public.payment_links
  ADD COLUMN IF NOT EXISTS allowed_methods JSONB NOT NULL DEFAULT '{"pix":true,"cartao":true,"boleto":false}'::jsonb;
