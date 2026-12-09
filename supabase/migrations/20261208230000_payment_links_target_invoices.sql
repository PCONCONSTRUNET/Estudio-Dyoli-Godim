-- Permite vincular faturas específicas (Por Fatura) a um link de pagamento gerado pelo Admin
ALTER TABLE public.payment_links
  ADD COLUMN IF NOT EXISTS target_invoice_ids JSONB NULL;
