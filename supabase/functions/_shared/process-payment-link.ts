import {
  buildPaymentConfirmedBotMessage,
  normalizeMpPaymentMethod,
  planPaymentLinkAmortization,
  roundCurrency2,
  type PendingInvoiceInput,
} from "./payment-link-plan.ts";

const WEBHOOK_URL = "http://217.76.50.145:3001/webhook/notificacao";
const WEBHOOK_TOKEN = "dyoli123";

function getBrasiliaDateAndTime(isoStr: string): { date: string; time: string } {
  const dt = new Date(isoStr);
  const safe = Number.isNaN(dt.getTime()) ? new Date() : dt;
  const dateFmt = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Sao_Paulo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(safe);
  const timeFmt = new Intl.DateTimeFormat("pt-BR", {
    timeZone: "America/Sao_Paulo",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(safe);
  return { date: dateFmt, time: timeFmt };
}

function normalizeWa(raw: string): string {
  let digits = (raw || "").replace(/\D/g, "").replace(/^0+/, "");
  if (digits.length === 10 || digits.length === 11) {
    digits = `55${digits}`;
  }
  return digits;
}

export async function processApprovedPaymentLink(
  supabase: any,
  payment: any,
): Promise<{ handled: boolean; alreadyProcessed?: boolean; link?: any }> {
  const extRef = String(payment?.external_reference || "");
  if (!extRef.startsWith("LINK_")) {
    return { handled: false };
  }

  const linkId = extRef.replace(/^LINK_/, "").trim();
  if (!linkId) {
    return { handled: false };
  }

  // Claim atômico para evitar processamento duplicado se o MP reenviar o webhook
  const { data: claimed, error: claimErr } = await supabase
    .from("payment_links")
    .update({ status: "processando" })
    .eq("id", linkId)
    .eq("status", "pendente")
    .select("*")
    .maybeSingle();

  if (claimErr) {
    throw claimErr;
  }

  if (!claimed) {
    const { data: existing } = await supabase
      .from("payment_links")
      .select("*")
      .eq("id", linkId)
      .maybeSingle();
    return {
      handled: true,
      alreadyProcessed: existing?.status === "pago",
      link: existing || null,
    };
  }

  try {
    const paidAmount = roundCurrency2(Number(payment.transaction_amount || claimed.valor || 0));
    const metodoReal = normalizeMpPaymentMethod(payment.payment_type_id, payment.payment_method_id);
    const paidAt = payment.date_approved || new Date().toISOString();
    const { date: brDate, time: brTime } = getBrasiliaDateAndTime(paidAt);

    // 1. Coleta faturas pendentes da cliente (se houver user_id cadastrado)
    const pendingItems: PendingInvoiceInput[] = [];
    if (claimed.user_id) {
      const [{ data: ags }, { data: vds }] = await Promise.all([
        supabase
          .from("agendamentos")
          .select("id, servico, variacao, valor, valor_pago, valor_desconto_credito, status, data_agendamento")
          .eq("user_id", claimed.user_id)
          .not("status", "in", '("cancelado","falta","aguardando_pagamento")'),
        supabase
          .from("vendas")
          .select("id, valor_total, valor_pago, pago, data_venda")
          .eq("cliente_id", claimed.user_id)
          .or("pago.eq.false,pago.is.null"),
      ]);

      for (const a of ags || []) {
        pendingItems.push({
          id: String(a.id),
          tipo: "agendamento",
          servico: a.variacao ? `${a.servico} · ${a.variacao}` : String(a.servico || "Atendimento"),
          data: String(a.data_agendamento || ""),
          valorTotal: Number(a.valor || 0),
          valorPagoDb: Number(a.valor_pago || 0),
          valorDescontoCredito: Number(a.valor_desconto_credito || 0),
        });
      }

      for (const v of vds || []) {
        if (v.pago) continue;
        pendingItems.push({
          id: String(v.id),
          tipo: "venda",
          servico: "Venda de Produtos",
          data: String(v.data_venda || ""),
          valorTotal: Number(v.valor_total || 0),
          valorPagoDb: Number(v.valor_pago || 0),
          valorDescontoCredito: 0,
        });
      }
    }

    const plan = planPaymentLinkAmortization(paidAmount, pendingItems);
    const obsLink = `Link MP #${payment.id}${claimed.descricao ? ` · ${claimed.descricao}` : ""}`;
    const statusFromValor = (pago: number, total: number) =>
      pago <= 0 ? "nao_pago" : pago >= total - 0.01 ? "quitado" : "quitado_parcial";

    // 2. Aplica abatimento em cascata (menor -> maior)
    for (const alloc of plan.allocations) {
      if (alloc.tipo === "agendamento") {
        const updatePayload: Record<string, unknown> = {
          valor_pago: alloc.novoValorPagoDb,
          paid_at: paidAt,
          forma_pagamento: metodoReal,
          // payment_id único por fatura evita colisão em caixa_movimentacoes(external_id)
          payment_id: `${payment.id}:${alloc.id}`,
        };
        if (alloc.quitada) {
          updatePayload.status = "concluido";
        }
        const { error: updErr } = await supabase
          .from("agendamentos")
          .update(updatePayload)
          .eq("id", alloc.id);
        if (updErr) throw updErr;

        await supabase.from("pagamento_historico").insert({
          agendamento_id: alloc.id,
          status_anterior: statusFromValor(
            roundCurrency2(alloc.valorPagoAntesDb + alloc.valorDescontoCredito),
            alloc.valorTotal,
          ),
          status_novo: statusFromValor(
            roundCurrency2(alloc.novoValorPagoDb + alloc.valorDescontoCredito),
            alloc.valorTotal,
          ),
          valor_anterior: roundCurrency2(alloc.valorPagoAntesDb + alloc.valorDescontoCredito),
          valor_novo: roundCurrency2(alloc.novoValorPagoDb + alloc.valorDescontoCredito),
          valor_delta: alloc.aPagar,
          total: alloc.valorTotal,
          acao: "registro",
          autor_nome: "Link Mercado Pago",
          observacao: obsLink,
        });
      } else {
        const { error: updVErr } = await supabase
          .from("vendas")
          .update({
            valor_pago: alloc.novoValorPagoDb,
            pago: alloc.quitada,
            forma_pagamento: metodoReal,
            paid_at: paidAt,
          })
          .eq("id", alloc.id);
        if (updVErr) throw updVErr;
      }
    }

    // 3. Se não havia pendente (cliente avulso/em dia) ou sobrou saldo excedente,
    //    lança como entrada paga no sistema e no Caixa.
    if (plan.saldoExcedente > 0.01) {
      const servicoLabel =
        (claimed.descricao || "").trim() ||
        (plan.valorAbatido > 0 ? "Saldo excedente via Link" : "Pagamento via Link");

      const { data: insertedAg, error: insErr } = await supabase
        .from("agendamentos")
        .insert({
          user_id: claimed.user_id || null,
          cliente_nome: claimed.cliente_nome,
          servico: servicoLabel,
          data_agendamento: brDate,
          horario: brTime,
          valor: plan.saldoExcedente,
          valor_pago: plan.saldoExcedente,
          forma_pagamento: metodoReal,
          status: "concluido",
          duracao_minutos: 30,
          origem: "link_pagamento",
          observacao: `${obsLink}${plan.valorAbatido > 0 ? " (valor excedente)" : ""}`,
          paid_at: paidAt,
          payment_id: `${payment.id}:link_${linkId}`,
        })
        .select("id")
        .single();

      if (insErr) throw insErr;

      if (insertedAg?.id) {
        await supabase.from("pagamento_historico").insert({
          agendamento_id: insertedAg.id,
          status_anterior: "nao_pago",
          status_novo: "quitado",
          valor_anterior: 0,
          valor_novo: plan.saldoExcedente,
          valor_delta: plan.saldoExcedente,
          total: plan.saldoExcedente,
          acao: "registro",
          autor_nome: "Link Mercado Pago",
          observacao: obsLink,
        });
      }
    }

    // 4. Finaliza registro do link de pagamento
    const faturasAbatidas = plan.allocations.map((a) => ({
      id: a.id,
      tipo: a.tipo,
      servico: a.servico,
      valor_abatido: a.aPagar,
      quitada: a.quitada,
    }));

    const { data: finalized, error: finErr } = await supabase
      .from("payment_links")
      .update({
        status: "pago",
        payment_id: String(payment.id),
        forma_pagamento: metodoReal,
        valor_abatido: plan.valorAbatido,
        valor_excedente: plan.saldoExcedente,
        faturas_abatidas: faturasAbatidas,
        paid_at: paidAt,
      })
      .eq("id", linkId)
      .select("*")
      .single();

    if (finErr) throw finErr;

    // 5. Notificações (push admin + mensagem da assistente virtual no WhatsApp)
    try {
      const resumo = plan.valorAbatido > 0
        ? `abateu R$ ${plan.valorAbatido.toFixed(2)} do pendente`
        : claimed.descricao || "Link de pagamento";
      await supabase.functions.invoke("send-push", {
        body: {
          role: "admin",
          title: "💰 Link pago!",
          message: `${claimed.cliente_nome} pagou R$ ${paidAmount.toFixed(2)} (${resumo})`,
          url: "/admin",
        },
      });
    } catch (e) {
      console.warn("send-push (payment_link) failed:", e);
    }

    try {
      const { data: lembreteCfg } = await supabase
        .from("configuracoes_lembretes")
        .select("ativo, mensagem")
        .eq("tipo", "pagamento_confirmado")
        .maybeSingle();

      // Se existir configuração salva e estiver explicitamente desativada, respeita o toggle do painel
      const envioAtivo = lembreteCfg ? Boolean(lembreteCfg.ativo) : true;
      if (envioAtivo) {
        let rawPhone = claimed.whatsapp || "";
        if (!rawPhone && claimed.user_id) {
          const { data: prof } = await supabase
            .from("profiles")
            .select("whatsapp")
            .eq("id", claimed.user_id)
            .maybeSingle();
          rawPhone = prof?.whatsapp || "";
        }
        const numero = normalizeWa(rawPhone);
        if (numero.length >= 12) {
          const mensagem = buildPaymentConfirmedBotMessage({
            clienteNome: claimed.cliente_nome,
            paidAmount,
            descricao: claimed.descricao,
            metodoReal,
            valorAbatido: plan.valorAbatido,
            saldoExcedente: plan.saldoExcedente,
            template: lembreteCfg?.mensagem || null,
          });
          const controller = new AbortController();
          const timeoutId = setTimeout(() => controller.abort(), 7000);
          try {
            const botResp = await fetch(WEBHOOK_URL, {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ numero, mensagem, token: WEBHOOK_TOKEN }),
              signal: controller.signal,
            });
            if (!botResp.ok) {
              console.warn("bot whatsapp payment confirmation failed:", botResp.status);
            }
          } finally {
            clearTimeout(timeoutId);
          }
        }
      }
    } catch (wppErr) {
      console.warn("whatsapp payment confirmation skipped:", wppErr);
    }

    return { handled: true, link: finalized };
  } catch (err) {
    // Reverte para pendente para permitir reprocessamento em retry do webhook ou botão Verificar
    await supabase
      .from("payment_links")
      .update({ status: "pendente" })
      .eq("id", linkId)
      .eq("status", "processando");
    throw err;
  }
}
