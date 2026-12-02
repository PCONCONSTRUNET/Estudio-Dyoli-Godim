import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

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
    } = body;

    if (mode === "payment_link") {
      return await handleCreatePaymentLink(supabase, {
        amount: Number(amount),
        description: String(description || "Atendimento").trim(),
        user_id: user_id || null,
        cliente_nome: String(cliente_nome || customer_name || "Cliente").trim(),
        whatsapp: String(whatsapp || "").replace(/\D/g, ""),
        customer_email,
        allowed_methods: allowed_methods || { pix: true, cartao: true, boleto: false },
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
  },
) {
  const { amount, description, user_id, cliente_nome, whatsapp, customer_email, allowed_methods } = params;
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
    .select("*")
    .eq("gateway", "mercadopago")
    .eq("ativo", true)
    .maybeSingle();

  if (!config?.access_token) {
    return new Response(JSON.stringify({ error: "Mercado Pago não está ativo ou configurado" }), {
      status: 400,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }

  const { data: linkRow, error: insErr } = await supabase
    .from("payment_links")
    .insert({
      user_id,
      cliente_nome,
      whatsapp,
      descricao: description || "Atendimento",
      valor: Math.round(amount * 100) / 100,
      status: "pendente",
      gateway: "mercadopago",
    })
    .select("*")
    .single();

  if (insErr || !linkRow) {
    return new Response(JSON.stringify({ error: insErr?.message || "Erro ao criar registro do link" }), {
      status: 500,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }

  try {
    const excludedTypes: Array<{ id: string }> = [];
    if (allowed_methods.boleto === false || (!allowed_methods.boleto && config.boleto_enabled === false)) {
      excludedTypes.push({ id: "ticket" });
    } else if (!allowed_methods.boleto) {
      excludedTypes.push({ id: "ticket" });
    }
    if (allowed_methods.pix === false) {
      excludedTypes.push({ id: "bank_transfer" });
    }
    if (allowed_methods.cartao === false) {
      excludedTypes.push({ id: "credit_card" }, { id: "debit_card" }, { id: "prepaid_card" });
    }

    const notificationUrl = getWebhookUrl(config.webhook_url, "mercadopago-webhook");
    const preference = {
      items: [{
        title: `${description || "Atendimento"} — Estúdio Dyoli Godim`,
        quantity: 1,
        unit_price: Math.round(amount * 100) / 100,
        currency_id: "BRL",
      }],
      payer: {
        name: cliente_nome,
        email: customer_email || "pagamentos@estudiodyoligodim.com.br",
      },
      external_reference: `LINK_${linkRow.id}`,
      payment_methods: {
        excluded_payment_types: excludedTypes,
        installments: 12,
      },
      back_urls: {
        success: "https://www.estudiodyoligodim.com.br/sucesso",
        failure: "https://www.estudiodyoligodim.com.br",
        pending: "https://www.estudiodyoligodim.com.br",
      },
      auto_return: "approved",
      ...(notificationUrl ? { notification_url: notificationUrl } : {}),
    };

    const mpRes = await fetch("https://api.mercadopago.com/checkout/preferences", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${config.access_token}`,
      },
      body: JSON.stringify(preference),
    });

    const mpData = await mpRes.json();
    if (!mpRes.ok || !mpData?.id || !mpData?.init_point) {
      await supabase.from("payment_links").delete().eq("id", linkRow.id);
      return new Response(
        JSON.stringify({ error: mpData?.message || "Mercado Pago recusou a geração do link", details: mpData }),
        { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } },
      );
    }

    const { data: updatedLink, error: updErr } = await supabase
      .from("payment_links")
      .update({
        preference_id: String(mpData.id),
        init_point: String(mpData.init_point),
      })
      .eq("id", linkRow.id)
      .select("*")
      .single();

    if (updErr) throw updErr;

    return new Response(JSON.stringify({ ok: true, link: updatedLink }), {
      status: 200,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  } catch (err) {
    await supabase.from("payment_links").delete().eq("id", linkRow.id);
    console.error("handleCreatePaymentLink error:", err);
    return new Response(JSON.stringify({ error: "Erro ao gerar link no Mercado Pago" }), {
      status: 500,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }
}
