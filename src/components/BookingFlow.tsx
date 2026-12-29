import { useState, useEffect } from "react";
import { ArrowLeft, Calendar, Clock, CheckCircle2, Copy, Check, CreditCard, FileText, Loader2, ExternalLink, Info } from "lucide-react";
import { QRCodeSVG } from "qrcode.react";
import pixIcon from "@/assets/pix-icon.png";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { supabase } from "@/integrations/supabase/client";
import { toast } from "sonner";
import { notifyAgendamentoConfirmado } from "@/lib/notify-webhook";
import { sendPush, showLocalNotification } from "@/lib/push-notify";
import AnamneseFormModal, { AnamneseTipo } from "@/components/AnamneseFormModal";
import { ClipboardList, CheckCircle } from "lucide-react";

interface BookingFlowProps {
  service: string;
  variation?: string;
  onBack: () => void;
  onConfirm: (bookingData?: { date: string; time: string; price: number; paidAmount: number; durationMinutes: number }) => void;
}

interface PaymentResponse {
  gateway: string;
  method: string;
  qr_code?: string;
  qr_code_base64?: string;
  qr_code_image?: string;
  payment_id?: string;
  charge_id?: string;
  init_point?: string;
  barcode?: string;
  boleto_url?: string;
  ticket_url?: string;
  expiration?: string;
  status?: string;
  message?: string;
  error?: string;
}

interface GatewayInfo {
  gateway: string;
  pix_enabled: boolean;
  cartao_enabled: boolean;
  boleto_enabled: boolean;
}

const BookingFlow = ({ service, variation, onBack, onConfirm }: BookingFlowProps) => {
  const [selectedDate, setSelectedDate] = useState<string>("");
  const [selectedTime, setSelectedTime] = useState<string>("");
  const [step, setStep] = useState<"date" | "confirm" | "payment" | "waiting">("date");
  const [copied, setCopied] = useState(false);
  const [paymentMode, setPaymentMode] = useState<"deposit" | "full">("full");
  const [selectedPaymentMethod, setSelectedPaymentMethod] = useState<"pix" | "cartao" | "boleto">("pix");
  const [paymentChoice, setPaymentChoice] = useState<"pix" | "recepcao">("pix");
  const [paymentLoading, setPaymentLoading] = useState(false);
  const [paymentData, setPaymentData] = useState<PaymentResponse | null>(null);
  const [availableMethods, setAvailableMethods] = useState<{ pix: boolean; cartao: boolean; boleto: boolean }>({ pix: true, cartao: false, boleto: false });
  const [gatewayInfo, setGatewayInfo] = useState<GatewayInfo | null>(null);
  const [agendamentoId, setAgendamentoId] = useState<string | null>(null);
  const [paymentExpiry, setPaymentExpiry] = useState<number>(0);
  const [timeLeft, setTimeLeft] = useState<number>(300); // 5 min in seconds
  const [observacao, setObservacao] = useState<string>("");

  const PIX_KEY = "+5548999779829";
  const PIX_NAME = "DYOLI GODIM";
  const PIX_CITY = "BRASIL";

  const generatePixPayload = (amount: number) => {
    const pad = (id: string, val: string) => {
      const len = val.length.toString().padStart(2, "0");
      return `${id}${len}${val}`;
    };

    const gui = pad("00", "br.gov.bcb.pix");
    const key = pad("01", PIX_KEY);
    const merchantAccount = pad("26", gui + key);
    const mcc = pad("52", "0000");
    const currency = pad("53", "986");
    const amountStr = pad("54", amount.toFixed(2));
    const country = pad("58", "BR");
    const name = pad("59", PIX_NAME);
    const city = pad("60", PIX_CITY);
    const txid = pad("05", "***");
    const additionalData = pad("62", txid);

    const payloadWithoutCRC = pad("00", "01") + merchantAccount + mcc + currency + amountStr + country + name + city + additionalData + "6304";

    // CRC16-CCITT
    let crc = 0xFFFF;
    for (let i = 0; i < payloadWithoutCRC.length; i++) {
      crc ^= payloadWithoutCRC.charCodeAt(i) << 8;
      for (let j = 0; j < 8; j++) {
        if (crc & 0x8000) {
          crc = (crc << 1) ^ 0x1021;
        } else {
          crc <<= 1;
        }
        crc &= 0xFFFF;
      }
    }
    return payloadWithoutCRC + crc.toString(16).toUpperCase().padStart(4, "0");
  };


  const [businessHours, setBusinessHours] = useState<Record<number, { open: string; close: string } | null>>({});
  const [hoursLoaded, setHoursLoaded] = useState(false);
  const [slotsError, setSlotsError] = useState(false);
  const [bookedSlots, setBookedSlots] = useState<Record<string, string[]>>({});
  const [serviceDuration, setServiceDuration] = useState(60);
  const [servicePrice, setServicePrice] = useState<number | null>(null);
  const [serviceDescricao, setServiceDescricao] = useState<string>("");
  const [serviceCategoria, setServiceCategoria] = useState<string>("");
  const [anamneseEnviada, setAnamneseEnviada] = useState(false);
  const [anamneseOpen, setAnamneseOpen] = useState(false);

  const loadInitialBookingData = async () => {
    setSlotsError(false);
    try {
      const [hoursRes, svcRes, gwRes] = await Promise.all([
        supabase.from("horarios_funcionamento").select("*"),
        supabase.from("servicos_app").select("duracao_minutos, nome, preco, descricao, categoria").eq("nome", service).maybeSingle(),
        (supabase.from as any)("gateway_configs").select("gateway, pix_enabled, cartao_enabled, boleto_enabled").eq("ativo", true),
      ]);

      if (hoursRes.error) throw hoursRes.error;
      if (hoursRes.data) {
        const map: Record<number, { open: string; close: string } | null> = {};
        hoursRes.data.forEach(d => {
          map[d.dia_semana] = d.aberto ? { open: d.hora_inicio, close: d.hora_fim } : null;
        });
        setBusinessHours(map);
      }

      if (svcRes.data?.duracao_minutos) setServiceDuration(svcRes.data.duracao_minutos);
      if (svcRes.data?.preco != null) setServicePrice(Number(svcRes.data.preco));
      if ((svcRes.data as any)?.descricao) setServiceDescricao((svcRes.data as any).descricao);
      if ((svcRes.data as any)?.categoria) setServiceCategoria((svcRes.data as any).categoria);

      if (gwRes.data && gwRes.data.length > 0) {
        const methods = { pix: false, cartao: false, boleto: false };
        (gwRes.data as GatewayInfo[]).forEach((gw) => {
          if (gw.pix_enabled) methods.pix = true;
          if (gw.cartao_enabled) methods.cartao = true;
          if (gw.boleto_enabled) methods.boleto = true;
        });
        setAvailableMethods(methods);
        setGatewayInfo(gwRes.data[0]);
      }

      await loadBookedSlots();
    } catch (err) {
      console.error("Erro ao carregar horários para agendamento:", err);
      setSlotsError(true);
      toast.error("Não foi possível carregar os horários. Verifique sua conexão e tente novamente.");
    } finally {
      setHoursLoaded(true);
    }
  };

  useEffect(() => {
    void loadInitialBookingData();
  }, []);

  // O banco recusa (23P01) quando outra cliente reservou o mesmo horário antes
  const handleSlotTaken = async (error: { code?: string } | null) => {
    if (error?.code !== "23P01") return false;
    toast.error("Este horário acabou de ser reservado. Escolha outro, por favor.");
    setSelectedTime("");
    setStep("date");
    try {
      await loadBookedSlots();
    } catch (err) {
      console.error("Erro ao atualizar horários:", err);
    }
    return true;
  };

  const loadBookedSlots = async () => {
    const today = new Date();
    const futureDate = new Date(today);
    futureDate.setDate(futureDate.getDate() + 15);
    const todayStr = new Date(today.getTime() - today.getTimezoneOffset() * 60000).toISOString().split("T")[0];
    const futureStr = new Date(futureDate.getTime() - futureDate.getTimezoneOffset() * 60000).toISOString().split("T")[0];

    // Load agendamentos + manual blocks in parallel
    const [agRes, blockRes] = await Promise.all([
      supabase.from("agendamentos").select("data_agendamento, horario, status, duracao_minutos")
        .gte("data_agendamento", todayStr).lte("data_agendamento", futureStr).in("status", ["pendente", "confirmado", "concluido"]),
      supabase.from("horarios_bloqueados").select("data, horario")
        .gte("data", todayStr).lte("data", futureStr),
    ]);
    if (agRes.error) throw agRes.error;
    if (blockRes.error) throw blockRes.error;

    const map: Record<string, string[]> = {};

    // Add booked slots (with duration)
    agRes.data?.forEach(a => {
      if (!map[a.data_agendamento]) map[a.data_agendamento] = [];
      const dur = a.duracao_minutos || 60;
      const [h, m] = a.horario.split(":").map(Number);
      const startMin = h * 60 + m;
      // Alinha à grade de 30 min: um encaixe às 09:15 também ocupa 09:00
      for (let slotMin = Math.floor(startMin / 30) * 30; slotMin < startMin + dur; slotMin += 30) {
        const slotStr = `${String(Math.floor(slotMin / 60)).padStart(2, "0")}:${String(slotMin % 60).padStart(2, "0")}`;
        if (!map[a.data_agendamento].includes(slotStr)) map[a.data_agendamento].push(slotStr);
      }
    });

    // Add manually blocked slots
    blockRes.data?.forEach(b => {
      if (!map[b.data]) map[b.data] = [];
      if (!map[b.data].includes(b.horario)) map[b.data].push(b.horario);
    });

    setBookedSlots(map);
  };

  const generateTimes = (open: string, close: string) => {
    const result: string[] = [];
    const [oh, om] = open.split(":").map(Number);
    const [ch, cm] = close.split(":").map(Number);
    const startMin = oh * 60 + om;
    const endMin = ch * 60 + (cm || 0);
    for (let m = startMin; m < endMin; m += 30) {
      result.push(`${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`);
    }
    return result;
  };

  const today = new Date();
  
  // Find exactly the next 3 open days
  const getNextOpenDates = (count: number) => {
    const openDates: Date[] = [];
    let offset = 1;
    // We check up to 30 days ahead to find the open ones, but stop as soon as we reach the desired count
    while (openDates.length < count && offset <= 30) {
      const d = new Date(today);
      d.setDate(d.getDate() + offset);
      // Check if this day of week is open
      if (businessHours[d.getDay()] !== null) {
        openDates.push(d);
      }
      offset++;
    }
    return openDates;
  };

  const dates = getNextOpenDates(3);

  const isDayOpen = (d: Date) => businessHours[d.getDay()] !== null;

  const getTimesForDate = (dateStr: string) => {
    const d = new Date(dateStr + "T12:00:00");
    const hours = businessHours[d.getDay()];
    if (!hours) return [];
    const allTimes = generateTimes(hours.open, hours.close);
    const booked = bookedSlots[dateStr] || [];
    // Filter: slot is available only if all consecutive slots needed by this service's duration are free
    return allTimes.filter(t => {
      const [h, m] = t.split(":").map(Number);
      const startMin = h * 60 + m;
      const [closeH, closeM] = hours.close.split(":").map(Number);
      const closeMin = closeH * 60 + (closeM || 0);
      // Check service fits before closing time
      if (startMin + serviceDuration > closeMin) return false;
      // Check no overlap with booked slots (30-min increments)
      for (let offset = 0; offset < serviceDuration; offset += 30) {
        const checkMin = startMin + offset;
        const checkStr = `${String(Math.floor(checkMin / 60)).padStart(2, "0")}:${String(checkMin % 60).padStart(2, "0")}`;
        if (booked.includes(checkStr)) return false;
      }
      return true;
    });
  };

  const times = selectedDate ? getTimesForDate(selectedDate) : [];

  const formatDate = (d: Date) => {
    const days = ["Dom", "Seg", "Ter", "Qua", "Qui", "Sex", "Sáb"];
    const months = ["Jan", "Fev", "Mar", "Abr", "Mai", "Jun", "Jul", "Ago", "Set", "Out", "Nov", "Dez"];
    return {
      day: days[d.getDay()],
      date: d.getDate().toString(),
      month: months[d.getMonth()],
      full: new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().split("T")[0],
    };
  };

  const getPrice = () => {
    if (servicePrice !== null) return servicePrice;
    if (variation === "Básica") return 170;
    if (variation === "Padrão") return 180;
    if (variation === "Premium") return 300;
    if (service.includes("Fio")) return 550;
    if (service.includes("Labial")) return 480;
    return 170;
  };

  const formatPrice = (value: number) =>
    `R$ ${Number.isInteger(value) ? value : value.toFixed(2).replace(".", ",")}`;

  const numericPrice = Math.round(getPrice() * 100) / 100;
  const price = formatPrice(numericPrice);
  const requiresDeposit = numericPrice > 300;
  const depositAmount = requiresDeposit ? `R$ ${Math.round(numericPrice * 0.3)}` : null;

  const getPaymentAmount = () => {
    if (!requiresDeposit) return numericPrice;
    return paymentMode === "deposit" ? Math.round(numericPrice * 0.3) : numericPrice;
  };

  const paymentAmount = getPaymentAmount();
  const pixPayload = generatePixPayload(paymentAmount);

  const handleCopyCode = async (text: string) => {
    await navigator.clipboard.writeText(text);
    setCopied(true);
    setTimeout(() => setCopied(false), 2500);
  };

  // Countdown timer for payment expiry
  useEffect(() => {
    if (step !== "payment" && step !== "waiting") return;
    if (paymentExpiry <= 0) return;
    const interval = setInterval(() => {
      const remaining = Math.max(0, Math.floor((paymentExpiry - Date.now()) / 1000));
      setTimeLeft(remaining);
      if (remaining <= 0) {
        clearInterval(interval);
        toast.error("Tempo de pagamento expirado. Agendamento cancelado.");
        // Cancel the agendamento
        if (agendamentoId) {
          // O .then() dispara a requisição (o client do Supabase é lazy). O filtro de
          // status impede cancelar um pagamento confirmado no último segundo.
          supabase.from("agendamentos").update({ status: "cancelado" })
            .eq("id", agendamentoId)
            .eq("status", "aguardando_pagamento")
            .then(({ error }) => {
              if (error) console.error("Erro ao cancelar agendamento expirado:", error);
            });
        }
        setStep("confirm");
        setPaymentData(null);
        setAgendamentoId(null);
      }
    }, 1000);
    return () => clearInterval(interval);
  }, [step, paymentExpiry, agendamentoId]);

  // Poll for payment confirmation via webhook
  useEffect(() => {
    if (step !== "payment" && step !== "waiting") return;
    if (!agendamentoId) return;
    const isLocal = !paymentData || paymentData.gateway === "local";
    if (isLocal) return; // local PIX doesn't poll

    let active = true;
    const poll = setInterval(async () => {
      if (!active || document.visibilityState === "hidden") return; // pausa em background
      try {
        const { data } = await supabase.from("agendamentos").select("status").eq("id", agendamentoId).maybeSingle();
        if (data?.status === "confirmado") {
          clearInterval(poll);
          toast.success("Pagamento confirmado! ✅");
          onConfirm({ date: selectedDate, time: selectedTime, price: numericPrice, paidAmount: paymentAmount, durationMinutes: serviceDuration });
        }
      } catch (err) {
        console.warn("Payment poll error:", err);
      }
    }, 5000); // 5s é suficiente — o webhook precisa de tempo para atualizar
    return () => { active = false; clearInterval(poll); };
  }, [step, agendamentoId, paymentData]);

  const handleCreatePayment = async () => {
    if (paymentLoading) return;
    setPaymentLoading(true);
    try {
      const { data: { user }, error: authErr } = await supabase.auth.getUser();
      if (authErr || !user) {
        toast.error(authErr ? "Sua sessão expirou. Faça login novamente." : "Faça login para continuar");
        return;
      }

      // 1. Create agendamento with status "aguardando_pagamento".
      // Esse status reserva o slot na agenda (via trigger), mas é OCULTADO
      // do painel admin e do histórico do cliente até o webhook do gateway
      // confirmar o pagamento — só então vira "confirmado" e aparece no sistema.
      const { data: agData, error: agError } = await supabase.from("agendamentos").insert({
        user_id: user.id,
        servico: service,
        variacao: variation || null,
        data_agendamento: selectedDate,
        horario: selectedTime,
        valor: numericPrice,
        valor_pago: 0,
        forma_pagamento: selectedPaymentMethod,
        status: "aguardando_pagamento",
        duracao_minutos: serviceDuration,
        observacao: observacao.trim(),
      }).select("id").single();

      if (agError || !agData) {
        if (await handleSlotTaken(agError)) return;
        toast.error("Erro ao criar agendamento. Tente novamente.");
        return;
      }

      const realAgendamentoId = agData.id;
      setAgendamentoId(realAgendamentoId);

      // ⚠️ NÃO dispara push/webhook de confirmação aqui — o agendamento está PENDENTE.
      // O admin e o cliente só serão notificados depois que o webhook do gateway
      // (mercadopago-webhook / woovi-webhook) confirmar o pagamento de fato.

      // 2. Create payment with real agendamento_id
      const res = await supabase.functions.invoke("create-payment", {
        body: {
          amount: paymentAmount,
          description: `${service}${variation ? ` — ${variation}` : ""}`,
          agendamento_id: realAgendamentoId,
          payment_method: selectedPaymentMethod,
          customer_email: user.email,
          customer_name: user.user_metadata?.nome,
        },
      });

      const result = res.data as PaymentResponse | null;
      if (res.error || !result || result?.error) {
        toast.error(result?.error || res.error?.message || "Erro ao iniciar pagamento. Tente novamente.");
        // Cancel the pending agendamento
        try {
          await supabase.from("agendamentos").update({ status: "cancelado" }).eq("id", realAgendamentoId);
        } catch (cancelErr) {
          console.warn("Erro ao cancelar agendamento pendente:", cancelErr);
        }
        return;
      }

      setPaymentData(result);
      const gatewayExpiration = result?.expiration ? new Date(result.expiration).getTime() : 0;
      const expiresAt = Number.isFinite(gatewayExpiration) && gatewayExpiration > Date.now()
        ? gatewayExpiration
        : Date.now() + 30 * 60 * 1000;
      setPaymentExpiry(expiresAt);
      setTimeLeft(Math.max(0, Math.floor((expiresAt - Date.now()) / 1000)));
      setStep("payment");
    } catch (err) {
      console.error("Payment error:", err);
      toast.error("Erro ao criar pagamento. Verifique sua conexão.");
    } finally {
      setPaymentLoading(false);
    }
  };

  const handleGoToPayment = async () => {
    if (paymentLoading) return;
    // Serviço gratuito (R$ 0): não passa pelo gateway de pagamento.
    // Cria o agendamento já confirmado, igual ao fluxo de recepção.
    if (numericPrice === 0 || paymentAmount === 0) {
      setPaymentLoading(true);
      try {
        const id = await createAgendamento("pix");
        if (!id) return;
        onConfirm({
          date: selectedDate,
          time: selectedTime,
          price: numericPrice,
          paidAmount: 0,
          durationMinutes: serviceDuration,
        });
      } finally {
        setPaymentLoading(false);
      }
      return;
    }
    await handleCreatePayment();
  };

  // Cria agendamento e dispara notificações; status sempre "confirmado".
  // forma: "pendente" → pagar na recepção. forma: "pix" → mostra QR local.
  const createAgendamento = async (forma: "pix" | "pendente") => {
    try {
      const { data: { user }, error: authErr } = await supabase.auth.getUser();
      if (authErr || !user) {
        toast.error(authErr ? "Sua sessão expirou. Faça login novamente." : "Faça login para continuar");
        return null;
      }
      const { data: agData, error: agError } = await supabase.from("agendamentos").insert({
        user_id: user.id,
        servico: service,
        variacao: variation || null,
        data_agendamento: selectedDate,
        horario: selectedTime,
        valor: numericPrice,
        valor_pago: 0,
        forma_pagamento: forma,
        status: "confirmado",
        duracao_minutos: serviceDuration,
        observacao: observacao.trim(),
      }).select("id").single();

      if (agError || !agData) {
        if (await handleSlotTaken(agError)) return null;
        console.error("Erro insert agendamento:", agError);
        toast.error("Erro ao criar agendamento. Tente novamente.");
        return null;
      }

      setAgendamentoId(agData.id);

      // Notificações em segundo plano para nunca travar a confirmação do cliente
      void (async () => {
        try {
          const { data: prof } = await supabase
            .from("profiles")
            .select("nome, whatsapp")
            .eq("id", user.id)
            .maybeSingle();
          void notifyAgendamentoConfirmado({
            numero: prof?.whatsapp || "",
            nome: prof?.nome || user.user_metadata?.nome || "",
            data: selectedDate,
            horario: selectedTime,
          }).catch(() => {});
          const formaTxt = forma === "pix" ? "(PIX online)" : "(pagar na recepção)";
          void sendPush({
            role: "admin",
            title: "🔔 Novo Agendamento!",
            message: `${prof?.nome || "Cliente"} — ${service} em ${selectedDate} às ${selectedTime} ${formaTxt}`,
            url: "/admin/",
          }).catch((e) => console.warn("admin push failed", e));

          const clienteMsg = forma === "pix"
            ? `${service} em ${selectedDate} às ${selectedTime}.`
            : `${service} em ${selectedDate} às ${selectedTime}. Pagamento na recepção.`;
          void sendPush({
            role: "cliente",
            user_id: user.id,
            title: "✅ Agendamento confirmado!",
            message: clienteMsg,
            url: "/",
          }).catch((e) => console.warn("cliente push failed", e));
          showLocalNotification("✅ Agendamento confirmado!", clienteMsg);
        } catch (e) {
          console.log("notify webhook skipped", e);
        }
      })();

      return agData.id;
    } catch (err) {
      console.error("Erro inesperado ao criar agendamento:", err);
      toast.error("Falha de conexão ao agendar. Tente novamente.");
      return null;
    }
  };

  const handleConfirmRecepcao = async () => {
    if (paymentLoading) return;
    setPaymentLoading(true);
    try {
      const id = await createAgendamento("pendente");
      if (!id) return;
      onConfirm({
        date: selectedDate,
        time: selectedTime,
        price: numericPrice,
        paidAmount: 0,
        durationMinutes: serviceDuration,
      });
    } finally {
      setPaymentLoading(false);
    }
  };

  const handleConfirmPixAgora = async () => {
    if (paymentLoading) return;
    setPaymentLoading(true);
    try {
      const id = await createAgendamento("pix");
      if (!id) return;
      setPaymentData({ gateway: "local", method: "pix" });
      setPaymentExpiry(Date.now() + 5 * 60 * 1000);
      setTimeLeft(300);
      setStep("payment");
    } finally {
      setPaymentLoading(false);
    }
  };


  // Detecta se este serviço exige anamnese
  const catLower = (serviceCategoria || "").toLowerCase();
  const nomeLower = (service || "").toLowerCase();
  let anamneseTipo: AnamneseTipo | null = null;
  if (nomeLower.includes("labial")) anamneseTipo = "labial";
  else if (catLower.includes("tatua")) anamneseTipo = "tatuagem";
  else if (catLower.includes("perfura") || catLower.includes("piercing")) anamneseTipo = "piercing";
  const exigeAnamnese = anamneseTipo !== null;

  if (step === "confirm") {
    return (
      <section className="min-h-screen bg-background px-6 py-8 flex flex-col lg:items-center lg:px-8">
        <div className="w-full lg:max-w-2xl">
        <button
          onClick={() => setStep("date")}
          className="ios-press flex items-center gap-2 text-muted-foreground hover:text-foreground transition-colors mb-8"
        >
          <ArrowLeft className="w-4 h-4" />
          <span className="font-body text-[14px]">Voltar</span>
        </button>

        <div className="flex-1 flex flex-col items-center justify-center text-center animate-fade-in">
          <div className="w-16 h-16 rounded-full bg-brand/10 flex items-center justify-center mb-6">
            <CheckCircle2 className="w-8 h-8 text-gold" />
          </div>
          <h2 className="font-heading text-3xl font-semibold text-foreground mb-2">
            Quase lá!
          </h2>
          <p className="font-body text-[13px] text-muted-foreground mb-8 max-w-xs">
            Confirme os detalhes do seu agendamento
          </p>

          <div className="w-full max-w-sm bg-card/80 backdrop-blur-sm rounded-3xl border border-border/60 p-6 space-y-4 text-left">
            <div>
              <p className="font-body text-[11px] text-muted-foreground uppercase tracking-widest font-medium">Serviço</p>
              <p className="font-body text-[14px] font-medium text-foreground mt-0.5">
                {service}{variation ? ` — ${variation}` : ""}
              </p>
              {serviceDescricao && (
                <p className="font-body text-[12px] text-muted-foreground mt-1.5 leading-relaxed whitespace-pre-line">
                  {serviceDescricao}
                </p>
              )}
            </div>
            <div className="flex gap-8">
              <div>
                <p className="font-body text-[11px] text-muted-foreground uppercase tracking-widest font-medium">Data</p>
                <p className="font-body text-[14px] font-medium text-foreground mt-0.5">{selectedDate}</p>
              </div>
              <div>
                <p className="font-body text-[11px] text-muted-foreground uppercase tracking-widest font-medium">Horário</p>
                <p className="font-body text-[14px] font-medium text-foreground mt-0.5">{selectedTime}</p>
              </div>
            </div>
            <div className="pt-3 border-t border-border/40">
              <div className="flex justify-between items-center">
                <p className="font-body text-[13px] text-muted-foreground">Valor total</p>
                <p className="font-heading text-xl font-bold text-foreground">{price}</p>
              </div>
            </div>
          </div>

          <div className="mt-4 p-3.5 rounded-2xl bg-secondary/30 backdrop-blur-sm border border-border/30 max-w-sm">
            <p className="font-body text-[12px] text-muted-foreground leading-relaxed">
              ⚠ Cancelamentos devem ser feitos com no mínimo 24h de antecedência.
            </p>
          </div>
        </div>

        {/* Observações do cliente */}
        <div className="w-full max-w-sm mt-6 lg:mx-auto">
          <label className="font-body text-[11px] text-muted-foreground uppercase tracking-widest font-medium mb-2.5 block text-left">
            Observações <span className="normal-case tracking-normal text-[11px] text-muted-foreground/60">(opcional)</span>
          </label>
          <textarea
            value={observacao}
            onChange={(e) => setObservacao(e.target.value.slice(0, 500))}
            placeholder="Ex: alergia a algum produto, gestante, sensibilidade na pele, preferências..."
            rows={3}
            className="w-full p-3 rounded-2xl border-2 border-border/60 bg-card text-foreground font-body text-[13px] placeholder:text-muted-foreground/50 focus:outline-none focus:border-brand/60 resize-none"
          />
          {observacao.length > 0 && (
            <p className="font-body text-[11px] text-muted-foreground/60 mt-1 text-right">{observacao.length}/500</p>
          )}
        </div>

        {/* Anamnese (obrigatória p/ labial, tatuagem, piercing) */}
        {exigeAnamnese && (
          <div className="w-full max-w-sm mt-6 lg:mx-auto">
            <p className="font-body text-[11px] text-muted-foreground uppercase tracking-widest font-medium mb-2.5 text-left">
              Ficha de anamnese <span className="text-brand-soft normal-case tracking-normal text-[11px] font-normal">(obrigatória)</span>
            </p>
            {anamneseEnviada ? (
              <div className="flex items-center gap-2 p-3.5 rounded-2xl border-2 border-brand/40 bg-brand/10">
                <CheckCircle className="w-5 h-5 text-gold shrink-0" />
                <div className="flex-1">
                  <p className="font-body text-[13px] font-semibold text-foreground">Ficha enviada</p>
                  <p className="font-body text-[11px] text-muted-foreground">Será analisada pela profissional</p>
                </div>
                <button
                  type="button"
                  onClick={() => setAnamneseOpen(true)}
                  className="text-[11px] font-body text-gold hover:underline"
                >
                  Editar
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => setAnamneseOpen(true)}
                className="ios-press w-full flex items-center gap-3 p-3.5 rounded-2xl border-2 border-rose/40 bg-rose/5 hover:bg-rose/10 transition-all text-left"
              >
                <ClipboardList className="w-5 h-5 text-brand-soft shrink-0" />
                <div className="flex-1">
                  <p className="font-body text-[13px] font-semibold text-foreground">Preencher ficha de anamnese</p>
                  <p className="font-body text-[11px] text-muted-foreground">
                    {anamneseTipo === "labial" && "Inclui orientação de uso de Aciclovir"}
                    {anamneseTipo === "tatuagem" && "Avaliação prévia obrigatória"}
                    {anamneseTipo === "piercing" && "Avaliação prévia obrigatória"}
                  </p>
                </div>
                <span className="text-brand-soft text-[18px] font-semibold">›</span>
              </button>
            )}
          </div>
        )}

        <div className="w-full max-w-sm mt-6 lg:mx-auto">
          <p className="font-body text-[11px] text-muted-foreground uppercase tracking-widest font-medium mb-2.5 text-left">
            Como deseja pagar? <span className="text-brand-soft normal-case tracking-normal text-[11px] font-normal">(toque para escolher)</span>
          </p>
          <div className="space-y-2.5">
            <button
              type="button"
              onClick={() => setPaymentChoice("pix")}
              aria-pressed={paymentChoice === "pix"}
              className={`ios-press w-full flex items-center gap-3 p-3.5 rounded-2xl border-2 transition-all ${
                paymentChoice === "pix"
                  ? "border-brand bg-brand/10 shadow-[0_4px_18px_-6px_hsl(var(--brand)/0.45)]"
                  : "border-border/60 bg-card hover:border-brand/40 hover:bg-brand/5"
              }`}
            >
              <img src={pixIcon} alt="PIX" className="w-6 h-6" />
              <div className="text-left">
                <p className="font-body text-[13px] font-semibold text-foreground">Pagar agora por PIX</p>
                <p className="font-body text-[11px] text-muted-foreground">QR Code instantâneo</p>
              </div>
              <div className={`ml-auto w-5 h-5 rounded-full border-2 flex items-center justify-center ${paymentChoice === "pix" ? "border-brand bg-brand" : "border-muted-foreground/40"}`}>
                {paymentChoice === "pix" && <Check className="w-3 h-3 text-charcoal" strokeWidth={3} />}
              </div>
            </button>

            <button
              type="button"
              onClick={() => setPaymentChoice("recepcao")}
              aria-pressed={paymentChoice === "recepcao"}
              className={`ios-press w-full flex items-center gap-3 p-3.5 rounded-2xl border-2 transition-all ${
                paymentChoice === "recepcao"
                  ? "border-brand bg-brand/10 shadow-[0_4px_18px_-6px_hsl(var(--brand)/0.45)]"
                  : "border-border/60 bg-card hover:border-brand/40 hover:bg-brand/5"
              }`}
            >
              <span className="text-xl">💰</span>
              <div className="text-left">
                <p className="font-body text-[13px] font-semibold text-foreground">Pagar na recepção</p>
                <p className="font-body text-[11px] text-muted-foreground">No dia do atendimento</p>
              </div>
              <div className={`ml-auto w-5 h-5 rounded-full border-2 flex items-center justify-center ${paymentChoice === "recepcao" ? "border-brand bg-brand" : "border-muted-foreground/40"}`}>
                {paymentChoice === "recepcao" && <Check className="w-3 h-3 text-charcoal" strokeWidth={3} />}
              </div>
            </button>
          </div>
        </div>

        <div className="pt-6 pb-4">
          <button
            onClick={paymentChoice === "pix" ? handleGoToPayment : handleConfirmRecepcao}
            disabled={paymentLoading || (exigeAnamnese && !anamneseEnviada)}
            className="ios-press w-full py-4 rounded-full bg-rose text-primary-foreground font-body font-semibold text-[15px] tracking-wide shadow-[0_4px_20px_-4px_hsl(340_30%_50%/0.4)] transition-all flex items-center justify-center gap-2.5 disabled:opacity-50"
          >
            {paymentLoading ? (
              <><Loader2 className="w-5 h-5 animate-spin" /> Confirmando...</>
            ) : exigeAnamnese && !anamneseEnviada ? (
              <><ClipboardList className="w-5 h-5" /> Preencha a anamnese</>
            ) : paymentChoice === "pix" ? (
              <><img src={pixIcon} alt="PIX" className="w-5 h-5" /> Gerar PIX — {formatPrice(paymentAmount)}</>
            ) : (
              <><CheckCircle2 className="w-5 h-5" /> Confirmar Agendamento</>
            )}
          </button>
        </div>
        </div>
        {exigeAnamnese && anamneseTipo && (
          <AnamneseFormModal
            open={anamneseOpen}
            onClose={() => setAnamneseOpen(false)}
            onSubmitted={() => { setAnamneseEnviada(true); setAnamneseOpen(false); }}
            tipo={anamneseTipo}
            servico={service}
          />
        )}
      </section>
    );
  }


  // Payment screen
  if (step === "payment") {
    const isLocalPix = !paymentData || paymentData.gateway === "local";
    const pixCode = isLocalPix ? pixPayload : (paymentData?.qr_code || pixPayload);
    const paymentLabel = requiresDeposit
      ? (paymentMode === "deposit" ? `Sinal: ${depositAmount}` : `Total: ${price}`)
      : `Total: ${price}`;
    const timerMin = Math.floor(timeLeft / 60);
    const timerSec = timeLeft % 60;
    const timerStr = `${timerMin}:${String(timerSec).padStart(2, "0")}`;
    const timerUrgent = timeLeft <= 60;

    if (paymentData?.method === "cartao" && paymentData.init_point) {
      return (
        <section className="min-h-screen bg-background px-6 py-8 flex flex-col items-center lg:px-8">
          <button onClick={async () => {
            if (agendamentoId) {
              await supabase.from("agendamentos").update({ status: "cancelado" }).eq("id", agendamentoId);
            }
            setAgendamentoId(null);
            setPaymentData(null);
            setStep("confirm");
          }} className="ios-press self-start flex items-center gap-2 text-muted-foreground hover:text-foreground transition-colors mb-8">
            <ArrowLeft className="w-4 h-4" /><span className="font-body text-[14px]">Voltar</span>
          </button>
          <div className="flex-1 flex flex-col items-center justify-center text-center animate-fade-in">
            {/* Timer */}
            <div className={`mb-4 px-4 py-2 rounded-full font-body text-[13px] font-semibold ${timerUrgent ? "bg-destructive/20 text-destructive animate-pulse" : "bg-brand/10 text-brand-soft"}`}>
              ⏱ Expira em {timerStr}
            </div>
            <CreditCard className="w-12 h-12 text-gold mb-4" />
            <h2 className="font-heading text-2xl font-semibold text-foreground mb-2">Pagamento com Cartão</h2>
            <p className="font-body text-[13px] text-muted-foreground mb-6 max-w-xs">Você será redirecionado para o checkout seguro</p>
            <a href={paymentData.init_point} target="_blank" rel="noopener noreferrer"
              className="ios-press w-full max-w-sm py-4 rounded-full bg-rose text-primary-foreground font-body font-semibold text-[15px] flex items-center justify-center gap-2">
              <ExternalLink className="w-5 h-5" /> Ir para o Checkout
            </a>
            <p className="mt-4 font-body text-[12px] text-muted-foreground flex items-center gap-2">
              <Loader2 className="w-4 h-4 animate-spin" /> Aguardando confirmação do pagamento...
            </p>
          </div>
        </section>
      );
    }

    if (paymentData?.method === "boleto") {
      return (
        <section className="min-h-screen bg-background px-6 py-8 flex flex-col items-center lg:px-8">
          <button onClick={async () => {
            if (agendamentoId) {
              await supabase.from("agendamentos").update({ status: "cancelado" }).eq("id", agendamentoId);
            }
            setAgendamentoId(null);
            setPaymentData(null);
            setStep("confirm");
          }} className="ios-press self-start flex items-center gap-2 text-muted-foreground hover:text-foreground transition-colors mb-8">
            <ArrowLeft className="w-4 h-4" /><span className="font-body text-[14px]">Voltar</span>
          </button>
          <div className="flex-1 flex flex-col items-center justify-center text-center animate-fade-in">
            <div className={`mb-4 px-4 py-2 rounded-full font-body text-[13px] font-semibold ${timerUrgent ? "bg-destructive/20 text-destructive animate-pulse" : "bg-brand/10 text-brand-soft"}`}>
              ⏱ Expira em {timerStr}
            </div>
            <FileText className="w-12 h-12 text-gold mb-4" />
            <h2 className="font-heading text-2xl font-semibold text-foreground mb-2">Boleto Gerado</h2>
            <p className="font-body text-[13px] text-muted-foreground mb-4">{paymentLabel}</p>
            {paymentData.barcode && (
              <div className="w-full max-w-sm space-y-3 mb-6">
                <p className="font-body text-[11px] text-muted-foreground uppercase tracking-widest font-medium">Código de barras</p>
                <div className="relative">
                  <div className="w-full px-4 py-3.5 rounded-2xl bg-card border border-border text-left font-body text-[12px] text-foreground/70 break-all pr-14">{paymentData.barcode}</div>
                  <button onClick={() => handleCopyCode(paymentData.barcode!)}
                    className="ios-press absolute right-2 top-1/2 -translate-y-1/2 w-10 h-10 rounded-xl bg-brand/10 flex items-center justify-center text-brand-soft">
                    {copied ? <Check className="w-4 h-4" /> : <Copy className="w-4 h-4" />}
                  </button>
                </div>
              </div>
            )}
            {paymentData.boleto_url && (
              <a href={paymentData.boleto_url} target="_blank" rel="noopener noreferrer"
                className="ios-press w-full max-w-sm py-4 rounded-full bg-rose text-primary-foreground font-body font-semibold text-[15px] flex items-center justify-center gap-2 mb-4">
                <ExternalLink className="w-5 h-5" /> Abrir Boleto
              </a>
            )}
            <p className="mt-4 font-body text-[12px] text-muted-foreground flex items-center gap-2">
              <Loader2 className="w-4 h-4 animate-spin" /> Aguardando confirmação do pagamento...
            </p>
          </div>
        </section>
      );
    }

    // PIX (gateway or local)
    return (
      <section className="min-h-screen bg-background px-6 py-8 flex flex-col lg:items-center lg:px-8">
        <button onClick={async () => {
            if (agendamentoId) {
              await supabase.from("agendamentos").update({ status: "cancelado" }).eq("id", agendamentoId);
            }
            setAgendamentoId(null);
            setPaymentData(null);
            setStep("confirm");
          }} className="ios-press flex items-center gap-2 text-muted-foreground hover:text-foreground transition-colors mb-6">
          <ArrowLeft className="w-4 h-4" /><span className="font-body text-[14px]">Voltar</span>
        </button>
        <div className="flex-1 flex flex-col items-center text-center animate-fade-in">
          <div className="w-14 h-14 rounded-full bg-brand/10 flex items-center justify-center mb-4">
            <img src={pixIcon} alt="PIX" className="w-7 h-7" />
          </div>
          <h2 className="font-heading text-2xl font-semibold text-foreground mb-1">Pagamento PIX</h2>
          {/* Timer */}
          <div className={`mt-2 mb-3 px-4 py-2 rounded-full font-body text-[13px] font-semibold ${timerUrgent ? "bg-destructive/20 text-destructive animate-pulse" : "bg-brand/10 text-brand-soft"}`}>
            ⏱ Expira em {timerStr}
          </div>
          <p className="font-body text-[13px] text-muted-foreground mb-5">{paymentLabel}</p>
          <div className="bg-white p-5 rounded-3xl shadow-[0_4px_24px_-6px_rgba(0,0,0,0.1)] mb-6">
            {paymentData?.qr_code_base64 ? (
              <img src={`data:image/png;base64,${paymentData.qr_code_base64}`} alt="QR Code" className="w-[220px] h-[220px]" />
            ) : paymentData?.qr_code_image ? (
              <img src={paymentData.qr_code_image} alt="QR Code" className="w-[220px] h-[220px]" />
            ) : (
              <QRCodeSVG value={pixCode} size={220} level="M" bgColor="#FFFFFF" fgColor="#1C1C1C" />
            )}
          </div>
          <div className="w-full max-w-sm space-y-3">
            <p className="font-body text-[11px] text-muted-foreground uppercase tracking-widest font-medium">PIX Copia e Cola</p>
            <div className="relative">
              <div className="w-full px-4 py-3.5 rounded-2xl bg-card border border-border text-left font-body text-[12px] text-foreground/70 break-all leading-relaxed pr-14 max-h-24 overflow-y-auto scrollbar-hide">{pixCode}</div>
              <button onClick={() => handleCopyCode(pixCode)}
                className="ios-press absolute right-2 top-1/2 -translate-y-1/2 w-10 h-10 rounded-xl bg-brand/10 flex items-center justify-center text-brand-soft hover:bg-brand/20 transition-all">
                {copied ? <Check className="w-4 h-4" /> : <Copy className="w-4 h-4" />}
              </button>
            </div>
            {copied && <p className="font-body text-[12px] text-gold font-medium animate-fade-in">✓ Código copiado!</p>}
          </div>

          {!isLocalPix ? (
            <div className="mt-6 p-3.5 rounded-2xl bg-secondary/30 backdrop-blur-sm border border-border/30 max-w-sm">
              <p className="font-body text-[12px] text-muted-foreground leading-relaxed flex items-center gap-2">
                <Loader2 className="w-4 h-4 animate-spin flex-shrink-0" />
                Aguardando confirmação do pagamento... O sistema validará automaticamente.
              </p>
            </div>
          ) : (
            <div className="mt-6 p-3.5 rounded-2xl bg-secondary/30 backdrop-blur-sm border border-border/30 max-w-sm">
              <p className="font-body text-[12px] text-muted-foreground leading-relaxed">
                Após o pagamento, clique em "Confirmar" abaixo.
              </p>
            </div>
          )}
        </div>
        <div className="pt-6 pb-4">
          {isLocalPix ? (
            <button
              disabled={paymentLoading}
              onClick={async () => {
                if (paymentLoading) return;
                setPaymentLoading(true);
                try {
                  // Mark local PIX agendamento as confirmado
                  if (agendamentoId) {
                    const { error } = await supabase.from("agendamentos").update({
                      status: "confirmado",
                      valor_pago: paymentAmount,
                      paid_at: new Date().toISOString(),
                    }).eq("id", agendamentoId);
                    if (error) {
                      toast.error("Erro ao confirmar pagamento. Tente novamente.");
                      return;
                    }
                  }
                  onConfirm({ date: selectedDate, time: selectedTime, price: numericPrice, paidAmount: paymentAmount, durationMinutes: serviceDuration });
                } catch {
                  toast.error("Falha de conexão ao confirmar. Tente novamente.");
                } finally {
                  setPaymentLoading(false);
                }
              }}
              className="ios-press w-full py-4 rounded-full bg-rose text-primary-foreground font-body font-semibold text-[15px] tracking-wide shadow-[0_4px_20px_-4px_hsl(340_30%_50%/0.4)] transition-all flex items-center justify-center gap-2 disabled:opacity-50"
            >
              {paymentLoading ? <><Loader2 className="w-5 h-5 animate-spin" /> Confirmando...</> : "Confirmar Agendamento"}
            </button>
          ) : (
            <p className="text-center font-body text-[12px] text-muted-foreground">
              O agendamento será confirmado automaticamente após o pagamento
            </p>
          )}
        </div>
      </section>
    );
  }

  return (
    <section className="min-h-screen bg-background px-6 py-8 lg:flex lg:flex-col lg:items-center lg:px-8">
      <button
        onClick={onBack}
        className="ios-press flex items-center gap-2 text-muted-foreground hover:text-foreground transition-colors mb-8"
      >
        <ArrowLeft className="w-4 h-4" />
        <span className="font-body text-[14px]">Voltar</span>
      </button>

      <div className="space-y-2 mb-6">
        <p className="font-body text-[11px] tracking-widest uppercase text-gold font-medium">Agendamento</p>
        <h2 className="font-heading text-3xl font-semibold text-foreground">
          Escolha a data
        </h2>
        <p className="font-body text-[13px] text-muted-foreground">
          {service}{variation ? ` — ${variation}` : ""}
        </p>
      </div>

      {/* Date picker */}
      <div className="mb-8">
        <div className="flex items-center gap-2 mb-4">
          <Calendar className="w-4 h-4 text-gold" />
          <span className="font-body text-[11px] uppercase tracking-widest text-muted-foreground font-medium">Selecione o dia</span>
        </div>
        {!hoursLoaded ? (
          <div className="flex items-center gap-2.5 py-6 text-muted-foreground font-body text-[13px]">
            <Loader2 className="w-4 h-4 animate-spin text-gold" />
            <span>Carregando datas disponíveis...</span>
          </div>
        ) : slotsError ? (
          <div className="rounded-2xl border border-rose/30 bg-rose/5 p-4 text-center space-y-2.5">
            <p className="font-body text-[13px] text-foreground">Não foi possível carregar os horários.</p>
            <button
              type="button"
              onClick={() => {
                setHoursLoaded(false);
                void loadInitialBookingData();
              }}
              className="ios-press px-4 py-2 rounded-full bg-rose text-primary-foreground font-body text-[12px] font-medium"
            >
              Tentar novamente
            </button>
          </div>
        ) : (
        <div className="flex gap-2.5 overflow-x-auto pb-2 -mx-2 px-2 scrollbar-hide">
          {dates.map((d) => {
            const info = formatDate(d);
            if (!isDayOpen(d)) return null;
            const isSelected = selectedDate === info.full;
            return (
              <button
                key={info.full}
                onClick={() => setSelectedDate(info.full)}
                className={`ios-press flex-shrink-0 w-[68px] py-3.5 rounded-2xl border text-center transition-all duration-200 ${
                  isSelected
                    ? "border-rose/60 bg-rose/10 text-foreground shadow-[0_2px_12px_-3px_hsl(340_30%_50%/0.25)]"
                    : "border-border/50 bg-card/60 backdrop-blur-sm text-muted-foreground hover:border-brand/30 hover:bg-card/80"
                }`}
              >
                <p className="font-body text-[11px] font-medium">{info.day}</p>
                <p className="font-heading text-lg font-semibold mt-0.5">{info.date}</p>
                <p className="font-body text-[11px] mt-0.5">{info.month}</p>
              </button>
            );
          })}
        </div>
        )}
      </div>

      {/* Time picker */}
      {selectedDate && (
        <div className="animate-fade-in">
          <div className="flex items-center gap-2 mb-4">
            <Clock className="w-4 h-4 text-gold" />
            <span className="font-body text-[11px] uppercase tracking-widest text-muted-foreground font-medium">Selecione o horário</span>
          </div>
          <div className="grid grid-cols-4 gap-2.5">
            {times.map((t) => {
              const isSelected = selectedTime === t;
              return (
                <button
                  key={t}
                  onClick={() => setSelectedTime(t)}
                  className={`ios-press py-3 rounded-2xl border text-center font-body text-[14px] transition-all duration-200 ${
                    isSelected
                      ? "border-rose/60 bg-rose/10 text-foreground font-semibold shadow-[0_2px_12px_-3px_hsl(340_30%_50%/0.25)]"
                      : "border-border/50 bg-card/60 backdrop-blur-sm text-muted-foreground hover:border-brand/30 hover:bg-card/80"
                  }`}
                >
                  {t}
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* Continue button */}
      {selectedDate && selectedTime && (
        <div className="mt-8 animate-fade-in">
          <button
            onClick={() => setStep("confirm")}
            className="ios-press w-full py-4 rounded-2xl bg-rose text-primary-foreground font-body font-semibold text-[15px] tracking-wide shadow-[0_4px_20px_-4px_hsl(340_30%_50%/0.4)] transition-all duration-200"
          >
            Continuar
          </button>
        </div>
      )}
    </section>
  );
};

export default BookingFlow;
