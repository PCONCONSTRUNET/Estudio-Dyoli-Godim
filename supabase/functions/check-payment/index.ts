import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { processApprovedPaymentLink } from "../_shared/process-payment-link.ts";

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

    const { payment_id, gateway, agendamento_id, payment_link_id } = await req.json();

    if (payment_link_id) {
      const { data: existingLink } = await supabase
        .from("payment_links")
        .select("*")
        .eq("id", payment_link_id)
        .maybeSingle();

      if (existingLink?.status === "pago") {
        return new Response(JSON.stringify({
          paid: true,
          status: "approved",
          payment_id: existingLink.payment_id,
          link: existingLink,
        }), {
          status: 200,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }

      const { data: config } = await supabase
        .from("gateway_configs")
        .select("access_token")
        .eq("gateway", "mercadopago")
        .maybeSingle();

      if (!config?.access_token) {
        return new Response(JSON.stringify({ error: "Mercado Pago não configurado" }), {
          status: 400,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }

      const searchUrl = `https://api.mercadopago.com/v1/payments/search?external_reference=${encodeURIComponent(`LINK_${payment_link_id}`)}&sort=date_created&criteria=desc&limit=5`;
      const res = await fetch(searchUrl, {
        headers: { Authorization: `Bearer ${config.access_token}` },
      });
      const searchData = await res.json();
      const results = Array.isArray(searchData?.results) ? searchData.results : [];
      const approved = results.find((p: any) => p?.status === "approved");

      if (approved) {
        const processed = await processApprovedPaymentLink(supabase, approved);
        return new Response(JSON.stringify({
          paid: true,
          status: "approved",
          payment_id: approved.id,
          link: processed.link,
        }), {
          status: 200,
          headers: { ...corsHeaders, "Content-Type": "application/json" },
        });
      }

      return new Response(JSON.stringify({
        paid: false,
        status: results[0]?.status || "pending",
      }), {
        status: 200,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    if (!gateway || (!payment_id && !agendamento_id)) {
      return new Response(JSON.stringify({ error: "gateway and payment_id or agendamento_id required" }), {
        status: 400,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // Get gateway config
    const { data: config } = await supabase
      .from("gateway_configs")
      .select("access_token")
      .eq("gateway", gateway)
      .single();

    if (!config?.access_token) {
      return new Response(JSON.stringify({ error: "Gateway não configurado" }), {
        status: 400,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // Check Mercado Pago payment status
    if (gateway === "mercadopago" && payment_id) {
      const res = await fetch(`https://api.mercadopago.com/v1/payments/${payment_id}`, {
        headers: { Authorization: `Bearer ${config.access_token}` },
      });
      const data = await res.json();

      return new Response(JSON.stringify({
        status: data.status,
        status_detail: data.status_detail,
        payment_id: data.id,
        amount: data.transaction_amount,
        paid: data.status === "approved",
      }), {
        status: 200,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }



    return new Response(JSON.stringify({ error: "Gateway não suportado" }), {
      status: 400,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  } catch (err) {
    console.error("check-payment error:", err);
    return new Response(JSON.stringify({ error: "Erro ao verificar pagamento" }), {
      status: 500,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }
});
