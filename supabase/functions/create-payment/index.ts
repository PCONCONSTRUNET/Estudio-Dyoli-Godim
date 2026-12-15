import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { processApprovedPaymentLink } from "../_shared/process-payment-link.ts";
import { sanitizeWhatsappStorage } from "../_shared/phone.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-connection-encrypted",
};

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { headers: corsHeaders });
  }

  try {
    const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
    const supabaseKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
    const supabase = createClient(supabaseUrl, supabaseKey);

    const body = await req.json();
    const {
      mode,
      amount,
      description,
      agendamento_id,
      payment_method,
      customer_email,
      customer_name,
      customer_cpf,
      user_id,
      cliente_nome,
      whatsapp,
      allowed_methods,
      is_sinal,
      target_invoice_ids,
      payment_link_id,
      method,
      card_data,
      payer_email,
      payer_name,
      payer_cpf,
    } = body;

    if (mode === "payment_link") {
      return await handleCreatePaymentLink(supabase, {
        amount: Number(amount),
        description: String(description || "Atendimento").trim(),
        user_id: user_id || null,
        cliente_nome: String(cliente_nome || customer_name || "Cliente").trim(),
        whatsapp: sanitizeWhatsappStorage(String(whatsapp || "")),
        customer_email,
        allowed_methods: allowed_methods || { pix: true, cartao: true, boleto: false },
        is_sinal: Boolean(is_sinal),
        target_invoice_ids: Array.isArray(target_invoice_ids) ? target_invoice_ids : null,
      });
    }

    if (mode === "get_payment_link") {
      return await handleGetPaymentLink(supabase, String(payment_link_id || ""));
    }

    if (mode === "pay_payment_link") {
      return await handlePayPaymentLink(supabase, {
        payment_link_id: String(payment_link_id || ""),
        method: String(method || "pix"),
        card_data,
        payer_email,
        payer_name,
        payer_cpf,
      });
    }

    if (!amount || !agendamento_id) {
      return new Response(JSON.stringify({ error: "amount and agendamento_id are required" }), {
        status: 400,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // Find active gateway
    const { data: gateways } = await supabase
      .from("gateway_configs")
      .select("*")
      .eq("ativo", true);

    if (!gateways || gateways.length === 0) {
      // No gateway active — return local PIX fallback
      return new Response(JSON.stringify({
        gateway: "local",
        method: "pix",
        message: "Nenhum gateway ativo. Use o PIX manual.",
      }), {
        status: 200,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // Determine which gateway and method to use
    const preferred_method = payment_method || "pix";

    // Find a gateway that supports the requested method
    let activeGateway = null;
    for (const gw of gateways) {
      if (preferred_method === "pix" && gw.pix_enabled) { activeGateway = gw; break; }
      if (preferred_method === "cartao" && gw.cartao_enabled) { activeGateway = gw; break; }
      if (preferred_method === "boleto" && gw.boleto_enabled) { activeGateway = gw; break; }
    }

    if (!activeGateway) {
      return new Response(JSON.stringify({
        gateway: "local",
        method: "pix",
        message: "Método de pagamento não disponível nos gateways ativos.",
      }), {
        status: 200,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // Route to the correct gateway
    if (activeGateway.gateway === "mercadopago") {
      return await handleMercadoPago(activeGateway, {
        amount, description, agendamento_id, payment_method: preferred_method,
        customer_email, customer_name, customer_cpf,
      });
    }

    return new Response(JSON.stringify({ gateway: "local", method: "pix" }), {
      status: 200,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  } catch (err) {
    console.error("create-payment error:", err);
    return new Response(JSON.stringify({ error: "Erro interno ao criar pagamento" }), {
      status: 500,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }
});

function getWebhookUrl(configuredUrl: string | null | undefined, functionName: string) {
  if (configuredUrl?.startsWith("https://")) return configuredUrl;
  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  return supabaseUrl ? `${supabaseUrl}/functions/v1/${functionName}` : undefined;
}

// ─── Mercado Pago ────────────────────────────────────────────────────────────

async function handleMercadoPago(
  config: any,
  params: { amount: number; description: string; agendamento_id: string; payment_method: string; customer_email?: string; customer_name?: string; customer_cpf?: string }
) {
  const { amount, description, agendamento_id, payment_method, customer_email, customer_name, customer_cpf } = params;
  const token = config.access_token;
  const notificationUrl = getWebhookUrl(config.webhook_url, "mercadopago-webhook");

  if (!token) {
    return new Response(JSON.stringify({ error: "Access token do Mercado Pago não configurado" }), {
      status: 400,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }

  try {
    // PIX payment
    if (payment_method === "pix") {
      // 30 min expiration (MP recomenda pelo menos 30 min para o cliente abrir o app do banco)
      const expDate = new Date(Date.now() + 30 * 60 * 1000).toISOString();
      const body: any = {
        transaction_amount: amount,
        description: description || "Agendamento",
        payment_method_id: "pix",
        date_of_expiration: expDate,
        payer: {
          email: customer_email || "cliente@email.com",
          first_name: customer_name || "Cliente",
        },
        external_reference: `WEB_${agendamento_id}`,
        ...(notificationUrl ? { notification_url: notificationUrl } : {}),
      };

      const res = await fetch("https://api.mercadopago.com/v1/payments", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
          "X-Idempotency-Key": `${agendamento_id}-pix-${Date.now()}`,
        },
        body: JSON.stringify(body),
      });

      const data = await res.json();
      console.log("MP PIX response:", JSON.stringify(data));

      if (data.id) {
        return new Response(JSON.stringify({
          gateway: "mercadopago",
          method: "pix",
          payment_id: data.id,
          status: data.status,
          qr_code: data.point_of_interaction?.transaction_data?.qr_code,
          qr_code_base64: data.point_of_interaction?.transaction_data?.qr_code_base64,
          ticket_url: data.point_of_interaction?.transaction_data?.ticket_url,
          expiration: data.date_of_expiration,
        }), {
          status: 200,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }

      return new Response(JSON.stringify({ error: "Erro ao gerar PIX", details: data }), {
        status: 400,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // Credit card — creates a preference (checkout link)
    if (payment_method === "cartao") {
      const preference = {
        items: [{
          title: description || "Agendamento",
          quantity: 1,
          unit_price: amount,
          currency_id: "BRL",
        }],
        payer: {
          email: customer_email || "cliente@email.com",
          name: customer_name || "Cliente",
        },
        external_reference: `WEB_${agendamento_id}`,
        payment_methods: {
          excluded_payment_types: [{ id: "ticket" }], // exclude boleto
          installments: 6,
        },
        back_urls: {
          success: "https://www.estudiodyoligodim.com.br/sucesso",
          failure: "https://www.estudiodyoligodim.com.br",
          pending: "https://www.estudiodyoligodim.com.br",
        },
        auto_return: "approved",
        notification_url: notificationUrl,
      };

      const res = await fetch("https://api.mercadopago.com/checkout/preferences", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify(preference),
      });

      const data = await res.json();
      console.log("MP Preference response:", JSON.stringify(data));

      if (data.id) {
        return new Response(JSON.stringify({
          gateway: "mercadopago",
          method: "cartao",
          preference_id: data.id,
          init_point: data.init_point,
          sandbox_init_point: data.sandbox_init_point,
        }), {
          status: 200,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }

      return new Response(JSON.stringify({ error: "Erro ao criar preferência", details: data }), {
        status: 400,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // Boleto
    if (payment_method === "boleto") {
      const body: any = {
        transaction_amount: amount,
        description: description || "Agendamento",
        payment_method_id: "bolbradesco",
        payer: {
          email: customer_email || "cliente@email.com",
          first_name: customer_name || "Cliente",
          identification: {
            type: "CPF",
            number: customer_cpf || "00000000000",
          },
        },
        external_reference: `WEB_${agendamento_id}`,
        ...(notificationUrl ? { notification_url: notificationUrl } : {}),
      };

      const res = await fetch("https://api.mercadopago.com/v1/payments", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
          "X-Idempotency-Key": `${agendamento_id}-boleto-${Date.now()}`,
        },
        body: JSON.stringify(body),
      });

      const data = await res.json();
      console.log("MP Boleto response:", JSON.stringify(data));

      if (data.id) {
        return new Response(JSON.stringify({
          gateway: "mercadopago",
          method: "boleto",
          payment_id: data.id,
          status: data.status,
          barcode: data.barcode?.content,
          boleto_url: data.transaction_details?.external_resource_url,
          expiration: data.date_of_expiration,
        }), {
          status: 200,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }

      return new Response(JSON.stringify({ error: "Erro ao gerar boleto", details: data }), {
        status: 400,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }
  } catch (err) {
    console.error("MercadoPago API error:", err);
    return new Response(JSON.stringify({ error: "Erro na API do Mercado Pago" }), {
      status: 500,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }

  return new Response(JSON.stringify({ error: "Método não suportado" }), {
    status: 400,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

function encodeTransparentMethods(
  allowed: { pix?: boolean; cartao?: boolean; boleto?: boolean },
  isSinal = false,
): string {
  const parts: string[] = [];
  if (allowed.pix !== false) parts.push("pix");
  if (allowed.cartao !== false) parts.push("cartao");
  if (allowed.boleto) parts.push("boleto");
  return `transparent:${parts.join(",") || "pix"}${isSinal ? "|sinal" : ""}`;
}

function translateMpCardError(statusDetail?: string | null, fallbackMsg?: string | null): string {
  const map: Record<string, string> = {
    cc_rejected_bad_filled_card_number: "Número do cartão inválido. Confira os dígitos e tente novamente.",
    cc_rejected_bad_filled_date: "Data de validade do cartão incorreta.",
    cc_rejected_bad_filled_other: "Dados do cartão inválidos. Revise as informações.",
    cc_rejected_bad_filled_security_code: "Código de segurança (CVV) inválido.",
    cc_rejected_blacklist: "Não foi possível processar com este cartão. Tente outro cartão ou PIX.",
    cc_rejected_call_for_authorize: "Pagamento não autorizado pela operadora. Tente outro cartão ou PIX.",
    cc_rejected_card_disabled: "Cartão bloqueado ou ainda não liberado para compras.",
    cc_rejected_card_error: "Não foi possível processar o cartão. Tente novamente ou use PIX.",
    cc_rejected_duplicated_payment: "Tentativa duplicada detectada. Aguarde alguns segundos antes de tentar novamente.",
    cc_rejected_high_risk: "Pagamento recusado por segurança. Recomendamos finalizar via PIX.",
    cc_rejected_insufficient_amount: "Saldo ou limite insuficiente no cartão.",
    cc_rejected_invalid_installments: "Parcelamento não aceito para este cartão.",
    cc_rejected_max_attempts: "Limite de tentativas atingido para este cartão.",
    cc_rejected_other_reason: "Pagamento recusado pela operadora do cartão.",
  };
  if (statusDetail && map[statusDetail]) return map[statusDetail];
  return fallbackMsg || "Não foi possível aprovar o pagamento. Tente novamente ou pague via PIX.";
}

async function handleCreatePaymentLink(
  supabase: any,
  params: {
    amount: number;
    description: string;
    user_id: string | null;
    cliente_nome: string;
    whatsapp: string;
    customer_email?: string;
    allowed_methods: { pix?: boolean; cartao?: boolean; boleto?: boolean };
    is_sinal?: boolean;
    target_invoice_ids?: string[] | null;
  },
) {
  const { amount, description, user_id, cliente_nome, whatsapp, allowed_methods, is_sinal, target_invoice_ids } = params;
  if (!Number.isFinite(amount) || amount <= 0) {
    return new Response(JSON.stringify({ error: "Informe um valor maior que zero" }), {
      status: 400,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }
  if (!cliente_nome) {
    return new Response(JSON.stringify({ error: "Informe o nome do cliente" }), {
      status: 400,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }

  const { data: config } = await supabase
    .from("gateway_configs")
    .select("id, ativo")
    .eq("gateway", "mercadopago")
    .eq("ativo", true)
    .maybeSingle();

  if (!config) {
    return new Response(JSON.stringify({ error: "Mercado Pago não está ativo ou configurado" }), {
      status: 400,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }

  const isSinalFlag = Boolean(is_sinal);
  let resolvedUserId: string | null = user_id || null;

  // Mesmo fluxo da agenda manual: se digitou um nome novo (sem perfil selecionado),
  // localiza perfil compatível ou cria automaticamente o cadastro da cliente com nome e WhatsApp.
  if (!resolvedUserId && cliente_nome.trim()) {
    const normalizeTxt = (s: string) =>
      (s || "")
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .toLowerCase()
        .trim();

    const cleanNome = cliente_nome.trim();
    const normNome = normalizeTxt(cleanNome);
    const typedFirst = normNome.split(/\s+/)[0] || "";
    const storedPhone = sanitizeWhatsappStorage(whatsapp);
    const cleanPhoneDigits = storedPhone.replace(/\D/g, "");

    const { data: exactProfs } = await supabase
      .from("profiles")
      .select("id, nome, whatsapp")
      .ilike("nome", cleanNome)
      .limit(5);

    const exactMatch = (exactProfs || []).find(
      (p: any) => normalizeTxt(p.nome || "") === normNome,
    );

    if (exactMatch?.id) {
      resolvedUserId = exactMatch.id;
      if (!exactMatch.whatsapp && storedPhone) {
        await supabase.from("profiles").update({ whatsapp: storedPhone }).eq("id", resolvedUserId);
      }
    } else if (cleanPhoneDigits.length >= 8) {
      const phoneSuffix = cleanPhoneDigits.slice(-8);
      const { data: phoneProfs } = await supabase
        .from("profiles")
        .select("id, nome, whatsapp")
        .ilike("whatsapp", `%${phoneSuffix}%`)
        .limit(10);

      const phoneMatch = (phoneProfs || []).find((p: any) => {
        const pFirst = normalizeTxt(p.nome || "").split(/\s+/)[0] || "";
        return !typedFirst || !pFirst || pFirst === typedFirst;
      });
      if (phoneMatch?.id) {
        resolvedUserId = phoneMatch.id;
      }
    }

    if (!resolvedUserId) {
      const fakeEmail = `manual_${globalThis.crypto?.randomUUID?.() || Date.now()}@estudiodyoligodim.com.br`;
      const { data: createdUser } = await supabase.auth.admin.createUser({
        email: fakeEmail,
        password: `Manual@${Date.now()}!XyZ`,
        email_confirm: true,
        user_metadata: { nome: cleanNome, whatsapp: storedPhone },
      });
      if (createdUser?.user?.id) {
        resolvedUserId = createdUser.user.id;
        await supabase
          .from("profiles")
          .upsert(
            { id: resolvedUserId, nome: cleanNome, whatsapp: storedPhone, credito_saldo: 0 },
            { onConflict: "id" },
          );
      }
    }
  }

  const cleanAllowed = {
    pix: allowed_methods.pix !== false,
    cartao: allowed_methods.cartao !== false,
    boleto: Boolean(allowed_methods.boleto),
  };
  const encodedMethods = encodeTransparentMethods(cleanAllowed, isSinalFlag);

  const basePayload = {
    user_id: resolvedUserId,
    cliente_nome,
    whatsapp,
    descricao: description || (isSinalFlag ? "Sinal — Atendimento" : "Atendimento"),
    valor: Math.round(amount * 100) / 100,
    status: "pendente",
    gateway: "mercadopago",
    preference_id: encodedMethods,
  };

  const cleanTargetIds = Array.isArray(target_invoice_ids)
    ? Array.from(new Set(target_invoice_ids.map((id) => String(id).trim()).filter(Boolean)))
    : [];

  let payload: Record<string, unknown> = {
    ...basePayload,
    allowed_methods: cleanAllowed,
    is_sinal: isSinalFlag,
    target_invoice_ids: !isSinalFlag && cleanTargetIds.length > 0 ? cleanTargetIds : null,
  };

  let insertRes = await supabase.from("payment_links").insert(payload).select("*").single();
  if (insertRes.error) {
    const errMsg = String(insertRes.error.message || "").toLowerCase();
    if (errMsg.includes("target_invoice_ids")) {
      const { target_invoice_ids: _omitT, ...restT } = payload;
      payload = restT;
      insertRes = await supabase.from("payment_links").insert(payload).select("*").single();
    }
    if (insertRes.error && String(insertRes.error.message || "").toLowerCase().includes("is_sinal")) {
      const { is_sinal: _omit, ...rest } = payload;
      payload = rest;
      insertRes = await supabase.from("payment_links").insert(payload).select("*").single();
    }
    if (insertRes.error && String(insertRes.error.message || "").toLowerCase().includes("allowed_methods")) {
      const { allowed_methods: _omit2, ...rest2 } = payload;
      payload = rest2;
      insertRes = await supabase.from("payment_links").insert(payload).select("*").single();
    }
  }

  const { data: linkRow, error: insErr } = insertRes;
  if (insErr || !linkRow) {
    return new Response(JSON.stringify({ error: insErr?.message || "Erro ao criar registro do link" }), {
      status: 500,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }

  const siteBase = (Deno.env.get("SITE_URL") || "https://www.estudiodyoligodim.com.br").replace(/\/+$/, "");
  const customCheckoutUrl = `${siteBase}/pagar/${linkRow.id}`;

  const { data: updatedLink, error: updErr } = await supabase
    .from("payment_links")
    .update({
      init_point: customCheckoutUrl,
    })
    .eq("id", linkRow.id)
    .select("*")
    .single();

  if (updErr) {
    await supabase.from("payment_links").delete().eq("id", linkRow.id);
    return new Response(JSON.stringify({ error: updErr.message || "Erro ao salvar URL do link" }), {
      status: 500,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }

  return new Response(JSON.stringify({ ok: true, link: updatedLink }), {
    status: 200,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

async function handleGetPaymentLink(supabase: any, paymentLinkId: string) {
  if (!paymentLinkId) {
    return new Response(JSON.stringify({ error: "Link não informado" }), {
      status: 400,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }

  const [{ data: link, error: linkErr }, { data: config }] = await Promise.all([
    supabase.from("payment_links").select("*").eq("id", paymentLinkId).maybeSingle(),
    supabase
      .from("gateway_configs")
      .select("public_key, pix_enabled, cartao_enabled, boleto_enabled, ativo")
      .eq("gateway", "mercadopago")
      .eq("ativo", true)
      .maybeSingle(),
  ]);

  if (linkErr || !link) {
    return new Response(JSON.stringify({ error: "Link de pagamento não encontrado" }), {
      status: 404,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }

  return new Response(
    JSON.stringify({
      ok: true,
      link: {
        id: link.id,
        cliente_nome: link.cliente_nome,
        descricao: link.descricao,
        valor: link.valor,
        status: link.status,
        forma_pagamento: link.forma_pagamento,
        paid_at: link.paid_at,
        created_at: link.created_at,
        preference_id: link.preference_id,
        allowed_methods: link.allowed_methods || null,
        is_sinal: Boolean(link.is_sinal) || String(link.preference_id || "").includes("|sinal"),
      },
      public_key: config?.public_key || null,
      gateway_methods: {
        pix: config?.pix_enabled !== false,
        cartao: config?.cartao_enabled !== false,
        boleto: Boolean(config?.boleto_enabled),
      },
    }),
    {
      status: 200,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    },
  );
}

async function handlePayPaymentLink(
  supabase: any,
  params: {
    payment_link_id: string;
    method: string;
    card_data?: any;
    payer_email?: string;
    payer_name?: string;
    payer_cpf?: string;
  },
) {
  const { payment_link_id, method, card_data, payer_email, payer_name, payer_cpf } = params;
  if (!payment_link_id) {
    return new Response(JSON.stringify({ error: "Link de pagamento inválido" }), {
      status: 400,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }

  const [{ data: linkRow, error: linkErr }, { data: config }] = await Promise.all([
    supabase.from("payment_links").select("*").eq("id", payment_link_id).maybeSingle(),
    supabase
      .from("gateway_configs")
      .select("access_token, webhook_url, ativo")
      .eq("gateway", "mercadopago")
      .eq("ativo", true)
      .maybeSingle(),
  ]);

  if (linkErr || !linkRow) {
    return new Response(JSON.stringify({ error: "Link de pagamento não encontrado" }), {
      status: 404,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }

  if (linkRow.status === "pago") {
    return new Response(JSON.stringify({
      ok: true,
      already_paid: true,
      paid: true,
      status: "approved",
      link: {
        id: linkRow.id,
        cliente_nome: linkRow.cliente_nome,
        descricao: linkRow.descricao,
        valor: linkRow.valor,
        status: linkRow.status,
        forma_pagamento: linkRow.forma_pagamento,
        paid_at: linkRow.paid_at,
      },
    }), {
      status: 200,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }

  if (linkRow.status === "cancelado" || linkRow.status === "expirado") {
    return new Response(JSON.stringify({ error: "Este link de pagamento foi cancelado ou expirou" }), {
      status: 400,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }

  if (!config?.access_token) {
    return new Response(JSON.stringify({ error: "Gateway Mercado Pago não configurado" }), {
      status: 400,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }

  const amount = Math.round(Number(linkRow.valor) * 100) / 100;
  const notificationUrl = getWebhookUrl(config.webhook_url, "mercadopago-webhook");
  const fullName = String(payer_name || linkRow.cliente_nome || "Cliente").trim();
  const [firstName, ...restName] = fullName.split(/\s+/);
  const lastName = restName.join(" ") || "Cliente";
  const safeEmail = String(payer_email || card_data?.payer?.email || "pagamentos@estudiodyoligodim.com.br").trim();

  try {
    if (method === "pix") {
      const expDate = new Date(Date.now() + 30 * 60 * 1000).toISOString();
      const pixBody: Record<string, unknown> = {
        transaction_amount: amount,
        description: `${linkRow.descricao || "Atendimento"} — Estúdio Dyoli Godim`,
        payment_method_id: "pix",
        date_of_expiration: expDate,
        payer: {
          email: safeEmail,
          first_name: firstName || "Cliente",
          last_name: lastName,
        },
        external_reference: `LINK_${linkRow.id}`,
        ...(notificationUrl ? { notification_url: notificationUrl } : {}),
      };

      const res = await fetch("https://api.mercadopago.com/v1/payments", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${config.access_token}`,
          "X-Idempotency-Key": `link-${linkRow.id}-pix-${Date.now()}`,
        },
        body: JSON.stringify(pixBody),
      });
      const mpData = await res.json();
      if (!res.ok || !mpData?.id) {
        return new Response(JSON.stringify({ error: mpData?.message || "Erro ao gerar QR Code PIX", details: mpData }), {
          status: 400,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }

      await supabase.from("payment_links").update({ payment_id: String(mpData.id) }).eq("id", linkRow.id);

      return new Response(JSON.stringify({
        ok: true,
        method: "pix",
        payment_id: mpData.id,
        status: mpData.status,
        qr_code: mpData.point_of_interaction?.transaction_data?.qr_code,
        qr_code_base64: mpData.point_of_interaction?.transaction_data?.qr_code_base64,
        ticket_url: mpData.point_of_interaction?.transaction_data?.ticket_url,
        expiration: mpData.date_of_expiration,
      }), {
        status: 200,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    if (method === "boleto") {
      const cpfDigits = String(payer_cpf || "").replace(/\D/g, "");
      if (cpfDigits.length !== 11) {
        return new Response(JSON.stringify({ error: "Informe um CPF válido com 11 dígitos para gerar o boleto" }), {
          status: 400,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }

      const boletoBody: Record<string, unknown> = {
        transaction_amount: amount,
        description: `${linkRow.descricao || "Atendimento"} — Estúdio Dyoli Godim`,
        payment_method_id: "bolbradesco",
        payer: {
          email: safeEmail,
          first_name: firstName || "Cliente",
          last_name: lastName,
          identification: {
            type: "CPF",
            number: cpfDigits,
          },
        },
        external_reference: `LINK_${linkRow.id}`,
        ...(notificationUrl ? { notification_url: notificationUrl } : {}),
      };

      const res = await fetch("https://api.mercadopago.com/v1/payments", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${config.access_token}`,
          "X-Idempotency-Key": `link-${linkRow.id}-boleto-${Date.now()}`,
        },
        body: JSON.stringify(boletoBody),
      });
      const mpData = await res.json();
      if (!res.ok || !mpData?.id) {
        return new Response(JSON.stringify({ error: mpData?.message || "Erro ao gerar boleto", details: mpData }), {
          status: 400,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }

      await supabase.from("payment_links").update({ payment_id: String(mpData.id) }).eq("id", linkRow.id);

      return new Response(JSON.stringify({
        ok: true,
        method: "boleto",
        payment_id: mpData.id,
        status: mpData.status,
        barcode: mpData.barcode?.content,
        boleto_url: mpData.transaction_details?.external_resource_url,
        expiration: mpData.date_of_expiration,
      }), {
        status: 200,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    if (method === "cartao") {
      if (!card_data?.token || !card_data?.payment_method_id) {
        return new Response(JSON.stringify({ error: "Dados do cartão incompletos" }), {
          status: 400,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }

      const cardBody: Record<string, unknown> = {
        transaction_amount: amount,
        token: String(card_data.token),
        description: `${linkRow.descricao || "Atendimento"} — Estúdio Dyoli Godim`,
        installments: Math.max(1, Number(card_data.installments || 1)),
        payment_method_id: String(card_data.payment_method_id),
        ...(card_data.issuer_id ? { issuer_id: Number(card_data.issuer_id) || card_data.issuer_id } : {}),
        payer: {
          email: safeEmail,
          first_name: firstName || "Cliente",
          last_name: lastName,
          ...(card_data.payer?.identification?.number
            ? {
                identification: {
                  type: card_data.payer.identification.type || "CPF",
                  number: String(card_data.payer.identification.number).replace(/\D/g, ""),
                },
              }
            : {}),
        },
        external_reference: `LINK_${linkRow.id}`,
        ...(notificationUrl ? { notification_url: notificationUrl } : {}),
      };

      const res = await fetch("https://api.mercadopago.com/v1/payments", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${config.access_token}`,
          "X-Idempotency-Key": `link-${linkRow.id}-card-${card_data.token}`,
        },
        body: JSON.stringify(cardBody),
      });
      const mpData = await res.json();

      if (!res.ok || !mpData?.id) {
        return new Response(
          JSON.stringify({
            ok: false,
            error: translateMpCardError(mpData?.status_detail, mpData?.message),
            details: mpData,
          }),
          { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } },
        );
      }

      if (mpData.status === "approved") {
        const processed = await processApprovedPaymentLink(supabase, mpData);
        return new Response(JSON.stringify({
          ok: true,
          method: "cartao",
          paid: true,
          status: "approved",
          payment_id: mpData.id,
          link: processed.link,
        }), {
          status: 200,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }

      if (mpData.status === "in_process" || mpData.status === "pending" || mpData.status === "authorized") {
        await supabase.from("payment_links").update({ payment_id: String(mpData.id) }).eq("id", linkRow.id);
        return new Response(JSON.stringify({
          ok: true,
          method: "cartao",
          paid: false,
          status: mpData.status,
          status_detail: mpData.status_detail,
          payment_id: mpData.id,
        }), {
          status: 200,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }

      return new Response(
        JSON.stringify({
          ok: false,
          paid: false,
          status: mpData.status,
          status_detail: mpData.status_detail,
          error: translateMpCardError(mpData.status_detail),
        }),
        { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } },
      );
    }

    return new Response(JSON.stringify({ error: "Método de pagamento inválido" }), {
      status: 400,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  } catch (err) {
    console.error("handlePayPaymentLink error:", err);
    return new Response(JSON.stringify({ error: "Erro ao processar pagamento no Mercado Pago" }), {
      status: 500,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }
}
