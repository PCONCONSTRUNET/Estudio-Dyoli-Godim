-- Adiciona configuração editável para aviso automático da assistente virtual ao confirmar pagamento
INSERT INTO public.configuracoes_lembretes (tipo, ativo, mensagem, horas_antes)
VALUES (
  'pagamento_confirmado',
  true,
  '✅ Olá, {nome}! Seu pagamento de *{valor}* ({forma}) foi confirmado! ✨

📌 Referente a: *{descricao}*{detalhe}

Obrigada! Qualquer dúvida, é só me chamar por aqui. 💖
— *Estúdio Dyoli Godim*',
  0
)
ON CONFLICT (tipo) DO NOTHING;
