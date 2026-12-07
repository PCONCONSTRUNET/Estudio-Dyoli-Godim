-- Marca links de pagamento que representam Sinal (depositam crédito na carteira da cliente)
ALTER TABLE public.payment_links
  ADD COLUMN IF NOT EXISTS is_sinal BOOLEAN NOT NULL DEFAULT false;
