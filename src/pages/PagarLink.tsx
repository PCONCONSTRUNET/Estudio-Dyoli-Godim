import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { QRCodeSVG } from "qrcode.react";
import {
  AlertCircle,
  Barcode,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  CreditCard,
  ExternalLink,
  Loader2,
  Lock,
  RefreshCw,
  ShieldCheck,
  Sparkles,
} from "lucide-react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import professionalImg from "@/assets/professional.png";
import pixIcon from "@/assets/pix-icon.png";
import {
  isValidCpfDigits,
  resolveAllowedMethods,
  type AllowedMethods,
} from "@/lib/custom-checkout";

declare global {
  interface Window {
    MercadoPago?: any;
  }
}

interface PublicLinkData {
  id: string;
  cliente_nome: string;
  descricao: string;
  valor: number;
  status: string;
  forma_pagamento: string | null;
  paid_at: string | null;
  created_at: string;
  preference_id?: string | null;
  allowed_methods?: Partial<AllowedMethods> | null;
  is_sinal?: boolean;
}

interface PixState {
  payment_id?: string | number;
  qr_code?: string;
  qr_code_base64?: string;
  ticket_url?: string;
  expiration?: string;
}

interface BoletoState {
  payment_id?: string | number;
  barcode?: string;
  boleto_url?: string;
  expiration?: string;
}

type PayMethod = "pix" | "cartao" | "boleto";

let mpSdkPromise: Promise<void> | null = null;
function loadMercadoPagoSdk(): Promise<void> {
  if (typeof window === "undefined") return Promise.resolve();
  if (window.MercadoPago) return Promise.resolve();
  if (mpSdkPromise) return mpSdkPromise;

  mpSdkPromise = new Promise((resolve, reject) => {
    const existing = document.querySelector<HTMLScriptElement>(
      'script[src="https://sdk.mercadopago.com/js/v2"]',
    );
    if (existing) {
      existing.addEventListener("load", () => resolve(), { once: true });
      existing.addEventListener("error", () => reject(new Error("Falha ao carregar SDK do Mercado Pago")), { once: true });
      return;
    }
    const script = document.createElement("script");
    script.src = "https://sdk.mercadopago.com/js/v2";
    script.async = true;
    script.onload = () => resolve();
    script.onerror = () => {
      mpSdkPromise = null;
      reject(new Error("Falha ao carregar SDK do Mercado Pago"));
    };
    document.head.appendChild(script);
  });

  return mpSdkPromise;
}

const formatBRL = (v: number) =>
  (Number(v) || 0).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });

const formatCpfMask = (raw: string) => {
  const d = raw.replace(/\D/g, "").slice(0, 11);
  if (d.length <= 3) return d;
  if (d.length <= 6) return `${d.slice(0, 3)}.${d.slice(3)}`;
  if (d.length <= 9) return `${d.slice(0, 3)}.${d.slice(3, 6)}.${d.slice(6)}`;
  return `${d.slice(0, 3)}.${d.slice(3, 6)}.${d.slice(6, 9)}-${d.slice(9)}`;
};

const formatPaidAt = (iso?: string | null) => {
  if (!iso) return "";
  try {
    return new Intl.DateTimeFormat("pt-BR", {
      dateStyle: "short",
      timeStyle: "short",
    }).format(new Date(iso));
  } catch {
    return "";
  }
};

export default function PagarLink() {
  const { id } = useParams<{ id: string }>();

  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [link, setLink] = useState<PublicLinkData | null>(null);
  const [publicKey, setPublicKey] = useState<string | null>(null);
  const [gatewayMethods, setGatewayMethods] = useState<AllowedMethods>({
    pix: true,
    cartao: true,
    boleto: false,
  });

  const [selectedMethod, setSelectedMethod] = useState<PayMethod>("pix");
  const [pixLoading, setPixLoading] = useState(false);
  const [pixData, setPixData] = useState<PixState | null>(null);
  const [pixError, setPixError] = useState<string | null>(null);
  const [secondsLeft, setSecondsLeft] = useState<number>(0);
  const [copiedPix, setCopiedPix] = useState(false);

  const [brickLoading, setBrickLoading] = useState(false);
  const [brickError, setBrickError] = useState<string | null>(null);
  const [cardError, setCardError] = useState<string | null>(null);
  const [cardPendingMessage, setCardPendingMessage] = useState<string | null>(null);
  const brickControllerRef = useRef<any>(null);

  const [boletoNome, setBoletoNome] = useState("");
  const [boletoEmail, setBoletoEmail] = useState("");
  const [boletoCpf, setBoletoCpf] = useState("");
  const [boletoLoading, setBoletoLoading] = useState(false);
  const [boletoData, setBoletoData] = useState<BoletoState | null>(null);
  const [copiedBarcode, setCopiedBarcode] = useState(false);

  const [checkingStatus, setCheckingStatus] = useState(false);

  const allowedMethods = useMemo(() => {
    if (!link) return { pix: true, cartao: true, boleto: false };
    return resolveAllowedMethods(link, gatewayMethods);
  }, [link, gatewayMethods]);

  const availableTabs = useMemo(() => {
    const tabs: PayMethod[] = [];
    if (allowedMethods.pix) tabs.push("pix");
    if (allowedMethods.cartao) tabs.push("cartao");
    if (allowedMethods.boleto) tabs.push("boleto");
    return tabs.length > 0 ? tabs : (["pix"] as PayMethod[]);
  }, [allowedMethods]);

  const fetchLink = useCallback(async () => {
    if (!id) {
      setLoadError("Link de pagamento inválido.");
      setLoading(false);
      return;
    }

    setLoading(true);
    setLoadError(null);
    try {
      const { data, error } = await supabase.functions.invoke("create-payment", {
        body: { mode: "get_payment_link", payment_link_id: id },
      });

      if (error || !data?.ok || !data?.link) {
        setLoadError(data?.error || "Link de pagamento não encontrado.");
        return;
      }

      const fetchedLink = data.link as PublicLinkData;
      const gwMethods = (data.gateway_methods || {
        pix: true,
        cartao: true,
        boleto: false,
      }) as AllowedMethods;

      setLink(fetchedLink);
      setPublicKey(data.public_key || null);
      setGatewayMethods(gwMethods);
      setBoletoNome(fetchedLink.cliente_nome || "");

      const resolved = resolveAllowedMethods(fetchedLink, gwMethods);
      if (resolved.pix) setSelectedMethod("pix");
      else if (resolved.cartao) setSelectedMethod("cartao");
      else if (resolved.boleto) setSelectedMethod("boleto");
    } catch (err: any) {
      setLoadError(err?.message || "Erro ao carregar link de pagamento.");
    } finally {
      setLoading(false);
    }
  }, [id]);

  useEffect(() => {
    void fetchLink();
  }, [fetchLink]);

  const generatePix = useCallback(async () => {
    if (!id || !link || link.status !== "pendente") return;
    setPixLoading(true);
    setPixError(null);
    try {
      const { data, error } = await supabase.functions.invoke("create-payment", {
        body: {
          mode: "pay_payment_link",
          payment_link_id: id,
          method: "pix",
          payer_name: link.cliente_nome,
        },
      });
      if (error || !data?.ok) {
        setPixError(data?.error || error?.message || "Não foi possível gerar o QR Code PIX.");
        return;
      }
      if (data.already_paid && data.link) {
        setLink(data.link);
        return;
      }
      setPixData({
        payment_id: data.payment_id,
        qr_code: data.qr_code,
        qr_code_base64: data.qr_code_base64,
        ticket_url: data.ticket_url,
        expiration: data.expiration,
      });
      const expMs = data.expiration ? new Date(data.expiration).getTime() : Date.now() + 30 * 60 * 1000;
      setSecondsLeft(Math.max(0, Math.floor((expMs - Date.now()) / 1000)));
    } catch (err: any) {
      setPixError(err?.message || "Erro ao gerar PIX.");
    } finally {
      setPixLoading(false);
    }
  }, [id, link]);

  // Gera PIX automaticamente ao abrir a aba PIX se ainda não foi gerado
  useEffect(() => {
    if (
      link?.status === "pendente" &&
      selectedMethod === "pix" &&
      !pixData &&
      !pixLoading &&
      !pixError
    ) {
      void generatePix();
    }
  }, [link?.status, selectedMethod, pixData, pixLoading, pixError, generatePix]);

  // Cronômetro regressivo do QR Code PIX
  useEffect(() => {
    if (!pixData || secondsLeft <= 0 || link?.status === "pago") return;
    const t = window.setInterval(() => {
      setSecondsLeft((s) => Math.max(0, s - 1));
    }, 1000);
    return () => window.clearInterval(t);
  }, [pixData, secondsLeft, link?.status]);

  const checkPaymentNow = useCallback(
    async (silent = false) => {
      if (!id || !link || link.status === "pago") return;
      if (!silent) setCheckingStatus(true);
      try {
        const { data } = await supabase.functions.invoke("check-payment", {
          body: { payment_link_id: id },
        });
        if (data?.paid && data?.link) {
          setLink(data.link as PublicLinkData);
          toast.success("Pagamento confirmado!");
        } else if (!silent) {
          toast.info("Pagamento ainda aguardando confirmação.");
        }
      } catch {
        if (!silent) toast.error("Não foi possível consultar o status agora.");
      } finally {
        if (!silent) setCheckingStatus(false);
      }
    },
    [id, link],
  );

  // Polling automático quando já gerou PIX / Boleto / Cartão em análise
  useEffect(() => {
    if (!id || link?.status !== "pendente") return;
    if (!pixData && !boletoData && !cardPendingMessage) return;

    const timer = window.setInterval(() => {
      if (document.visibilityState === "hidden") return;
      void checkPaymentNow(true);
    }, 4500);

    return () => window.clearInterval(timer);
  }, [id, link?.status, pixData, boletoData, cardPendingMessage, checkPaymentNow]);

  // Monta o CardPayment Brick transparente do Mercado Pago ao selecionar a aba Cartão
  useEffect(() => {
    if (link?.status !== "pendente" || selectedMethod !== "cartao") {
      if (brickControllerRef.current) {
        try {
          brickControllerRef.current.unmount();
        } catch {
          // ignore
        }
        brickControllerRef.current = null;
      }
      return;
    }

    if (!publicKey) {
      setBrickError("Chave pública do Mercado Pago não configurada.");
      return;
    }

    let cancelled = false;
    setBrickLoading(true);
    setBrickError(null);
    setCardError(null);

    void (async () => {
      try {
        await loadMercadoPagoSdk();
        if (cancelled || !window.MercadoPago) return;

        const mp = new window.MercadoPago(publicKey, { locale: "pt-BR" });
        const bricksBuilder = mp.bricks();
        const containerEl = document.getElementById("mp-card-payment-brick");
        if (containerEl) containerEl.innerHTML = "";

        const controller = await bricksBuilder.create("cardPayment", "mp-card-payment-brick", {
          initialization: {
            amount: Number(link.valor),
            payer: {
              email: "",
            },
          },
          customization: {
            visual: {
              style: {
                theme: "dark",
                customVariables: {
                  formBackgroundColor: "#1b1b1e",
                  baseColor: "#d4af37",
                  textPrimaryColor: "#faf7f2",
                  textSecondaryColor: "#b8b2a6",
                  inputBackgroundColor: "#26262a",
                  borderRadiusMedium: "14px",
                },
              },
              texts: {
                formTitle: "Dados do cartão",
                formSubmit: `Pagar ${formatBRL(link.valor)}`,
              },
            },
            paymentMethods: {
              maxInstallments: 12,
            },
          },
          callbacks: {
            onReady: () => {
              if (!cancelled) setBrickLoading(false);
            },
            onSubmit: async (cardFormData: any) => {
              setCardError(null);
              setCardPendingMessage(null);
              const { data, error } = await supabase.functions.invoke("create-payment", {
                body: {
                  mode: "pay_payment_link",
                  payment_link_id: id,
                  method: "cartao",
                  card_data: cardFormData,
                  payer_email: cardFormData?.payer?.email,
                  payer_name: link.cliente_nome,
                },
              });

              if (error || !data?.ok) {
                const msg =
                  data?.error ||
                  error?.message ||
                  "Não foi possível processar o cartão. Confira os dados ou tente via PIX.";
                setCardError(msg);
                toast.error(msg);
                return;
              }

              if (data.paid && data.link) {
                setLink(data.link as PublicLinkData);
                toast.success("Pagamento aprovado!");
                return;
              }

              setCardPendingMessage(
                "Pagamento em processamento pela operadora. Assim que aprovar, esta tela atualizará automaticamente.",
              );
              toast.info("Pagamento em análise pelo banco.");
            },
            onError: (err: any) => {
              console.warn("MercadoPago Brick error:", err);
              if (!cancelled) {
                setBrickLoading(false);
              }
            },
          },
        });

        if (cancelled) {
          controller?.unmount?.();
        } else {
          brickControllerRef.current = controller;
          setBrickLoading(false);
        }
      } catch (err: any) {
        if (!cancelled) {
          setBrickLoading(false);
          setBrickError(err?.message || "Não foi possível carregar o formulário do cartão.");
        }
      }
    })();

    return () => {
      cancelled = true;
      if (brickControllerRef.current) {
        try {
          brickControllerRef.current.unmount();
        } catch {
          // ignore
        }
        brickControllerRef.current = null;
      }
    };
  }, [id, link?.status, link?.valor, link?.cliente_nome, publicKey, selectedMethod]);

  const handleGenerateBoleto = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!id || !link) return;
    if (!boletoNome.trim()) {
      toast.error("Informe seu nome completo");
      return;
    }
    if (!boletoEmail.includes("@")) {
      toast.error("Informe um e-mail válido");
      return;
    }
    if (!isValidCpfDigits(boletoCpf)) {
      toast.error("Informe um CPF válido com 11 dígitos");
      return;
    }

    setBoletoLoading(true);
    try {
      const { data, error } = await supabase.functions.invoke("create-payment", {
        body: {
          mode: "pay_payment_link",
          payment_link_id: id,
          method: "boleto",
          payer_name: boletoNome.trim(),
          payer_email: boletoEmail.trim(),
          payer_cpf: boletoCpf.replace(/\D/g, ""),
        },
      });
      if (error || !data?.ok) {
        toast.error(data?.error || error?.message || "Erro ao gerar boleto");
        return;
      }
      setBoletoData({
        payment_id: data.payment_id,
        barcode: data.barcode,
        boleto_url: data.boleto_url,
        expiration: data.expiration,
      });
      toast.success("Boleto gerado!");
    } catch (err: any) {
      toast.error(err?.message || "Erro ao gerar boleto");
    } finally {
      setBoletoLoading(false);
    }
  };

  const handleCopyText = async (text: string, onSuccess: (v: boolean) => void, label: string) => {
    try {
      await navigator.clipboard.writeText(text);
      onSuccess(true);
      toast.success(`${label} copiado!`);
      window.setTimeout(() => onSuccess(false), 2500);
    } catch {
      toast.error("Não foi possível copiar automaticamente.");
    }
  };

  const mins = Math.floor(secondsLeft / 60);
  const secs = secondsLeft % 60;
  const timerLabel = `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;

  return (
    <div className="relative min-h-screen overflow-x-hidden bg-[#121214] text-primary-foreground flex flex-col items-center justify-center px-4 py-8">
      {/* Ambient luxury glow matching studio identity */}
      <div
        className="pointer-events-none fixed inset-0 opacity-90"
        style={{
          background:
            "radial-gradient(circle at 20% 15%, rgba(212,175,55,0.08), transparent 45%), radial-gradient(circle at 80% 80%, rgba(192,132,151,0.08), transparent 45%)",
        }}
      />

      <div className="relative z-10 w-full max-w-md space-y-5">
        {/* Studio Header */}
        <header className="flex items-center justify-between gap-3 px-1">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-11 h-11 rounded-full overflow-hidden border border-gold/40 shrink-0 shadow-md">
              <img
                src={professionalImg}
                alt="Estúdio Dyoli Godim"
                className="w-full h-full object-cover object-top"
              />
            </div>
            <div className="min-w-0">
              <p className="font-heading text-[16px] font-semibold text-primary-foreground truncate">
                Estúdio Dyoli Godim
              </p>
              <p className="font-body text-[11px] text-gold/80 flex items-center gap-1">
                <Lock className="w-3 h-3" /> Pagamento seguro direto no estúdio
              </p>
            </div>
          </div>
          <span className="shrink-0 inline-flex items-center gap-1 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-1 font-body text-[11px] font-medium text-emerald-300">
            <ShieldCheck className="w-3 h-3" /> SSL
          </span>
        </header>

        {loading ? (
          <div className="rounded-3xl border border-primary-foreground/[0.08] bg-charcoal/80 backdrop-blur-xl p-10 text-center space-y-3 shadow-2xl">
            <Loader2 className="w-8 h-8 animate-spin text-gold mx-auto" />
            <p className="font-body text-[13px] text-primary-foreground/70">
              Carregando informações do pagamento...
            </p>
          </div>
        ) : loadError || !link ? (
          <div className="rounded-3xl border border-red-500/20 bg-charcoal/85 backdrop-blur-xl p-8 text-center space-y-4 shadow-2xl">
            <AlertCircle className="w-10 h-10 text-brand-soft mx-auto" />
            <div className="space-y-1">
              <h1 className="font-heading text-xl font-semibold text-primary-foreground">
                Link indisponível
              </h1>
              <p className="font-body text-[13px] text-primary-foreground/65">
                {loadError || "Não encontramos este link de pagamento."}
              </p>
            </div>
            <Link
              to="/"
              className="inline-flex items-center justify-center rounded-full bg-brand/15 border border-brand/30 px-5 py-2.5 font-body text-[13px] font-medium text-brand-soft hover:bg-brand/25 transition-colors"
            >
              Ir para o site do estúdio
            </Link>
          </div>
        ) : link.status === "pago" ? (
          <div className="rounded-3xl border border-emerald-500/30 bg-charcoal/85 backdrop-blur-xl p-7 text-center space-y-5 shadow-2xl">
            <div className="w-16 h-16 rounded-full bg-emerald-500/15 border border-emerald-500/30 flex items-center justify-center mx-auto">
              <CheckCircle2 className="w-9 h-9 text-emerald-400" />
            </div>
            <div className="space-y-1.5">
              <p className="font-body text-[11px] uppercase tracking-[0.2em] text-emerald-400 font-semibold">
                Comprovante
              </p>
              <h1 className="font-heading text-2xl font-semibold text-primary-foreground">
                Pagamento Confirmado!
              </h1>
              <p className="font-body text-[13px] text-primary-foreground/70">
                Obrigada, <strong className="text-primary-foreground">{link.cliente_nome}</strong>. Seu pagamento já foi registrado automaticamente no sistema.
              </p>
            </div>

            <div className="rounded-2xl border border-primary-foreground/[0.08] bg-black/25 p-4 space-y-2 text-left">
              <div className="flex justify-between gap-2 text-[12px] font-body">
                <span className="text-primary-foreground/55">Referência</span>
                <span className="text-primary-foreground font-medium text-right">{link.descricao}</span>
              </div>
              <div className="flex justify-between gap-2 text-[12px] font-body">
                <span className="text-primary-foreground/55">Valor pago</span>
                <span className="text-gold font-heading font-bold text-[15px]">
                  {formatBRL(link.valor)}
                </span>
              </div>
              {link.forma_pagamento && (
                <div className="flex justify-between gap-2 text-[12px] font-body">
                  <span className="text-primary-foreground/55">Forma</span>
                  <span className="text-primary-foreground uppercase font-medium">
                    {link.forma_pagamento}
                  </span>
                </div>
              )}
              {link.paid_at && (
                <div className="flex justify-between gap-2 text-[12px] font-body">
                  <span className="text-primary-foreground/55">Data/Hora</span>
                  <span className="text-primary-foreground/80">{formatPaidAt(link.paid_at)}</span>
                </div>
              )}
            </div>

            <Link
              to="/"
              className="block w-full py-3.5 rounded-full bg-brand/20 border border-brand/40 hover:bg-brand/30 text-brand-soft font-body text-[13px] font-semibold transition-all"
            >
              Voltar para o Estúdio Dyoli Godim
            </Link>
          </div>
        ) : link.status === "cancelado" || link.status === "expirado" ? (
          <div className="rounded-3xl border border-primary-foreground/[0.1] bg-charcoal/85 backdrop-blur-xl p-8 text-center space-y-4 shadow-2xl">
            <Clock className="w-10 h-10 text-amber-400 mx-auto" />
            <div className="space-y-1">
              <h1 className="font-heading text-xl font-semibold text-primary-foreground">
                Link encerrado
              </h1>
              <p className="font-body text-[13px] text-primary-foreground/65">
                Este link de pagamento foi cancelado ou expirou. Solicite um novo link diretamente com o estúdio.
              </p>
            </div>
          </div>
        ) : (
          <div className="rounded-3xl border border-primary-foreground/[0.1] bg-charcoal/85 backdrop-blur-2xl shadow-2xl overflow-hidden">
            {/* Resumo do Pedido */}
            <div className="px-5 py-5 border-b border-primary-foreground/[0.08] bg-gradient-to-br from-brand/[0.09] via-transparent to-rose/[0.06]">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0 space-y-1">
                  <p className="font-body text-[11px] uppercase tracking-[0.2em] text-gold/85 font-semibold flex items-center gap-1">
                    <Sparkles className="w-3 h-3" /> Cobrança para {link.cliente_nome}
                  </p>
                  <h1 className="font-heading text-[18px] font-semibold text-primary-foreground leading-snug">
                    {link.descricao}
                  </h1>
                  {(link.is_sinal || String(link.preference_id || "").includes("|sinal")) && (
                    <span className="inline-flex items-center rounded-full bg-blue-500/15 border border-blue-500/30 px-2.5 py-0.5 font-body text-[11px] font-medium text-blue-300">
                      Sinal · Crédito na carteira
                    </span>
                  )}
                </div>
                <div className="text-right shrink-0">
                  <p className="font-body text-[11px] uppercase tracking-wider text-primary-foreground/50">
                    Total
                  </p>
                  <p className="font-heading text-[24px] font-bold text-gold tabular-nums leading-tight">
                    {formatBRL(link.valor)}
                  </p>
                </div>
              </div>
            </div>

            {/* Seletor de Forma de Pagamento */}
            <div className="px-5 pt-4">
              <p className="font-body text-[11px] uppercase tracking-wider text-primary-foreground/60 mb-2">
                Escolha como deseja pagar
              </p>
              <div className={`grid gap-2 ${availableTabs.length === 3 ? "grid-cols-3" : availableTabs.length === 2 ? "grid-cols-2" : "grid-cols-1"}`}>
                {availableTabs.map((tab) => {
                  const active = selectedMethod === tab;
                  return (
                    <button
                      key={tab}
                      type="button"
                      onClick={() => setSelectedMethod(tab)}
                      className={`py-2.5 px-3 rounded-2xl border font-body text-[12px] font-semibold flex items-center justify-center gap-2 transition-all ${
                        active
                          ? "bg-brand/15 border-brand/60 text-brand-soft shadow-[0_0_20px_-8px_rgba(212,175,55,0.45)]"
                          : "bg-primary-foreground/[0.04] border-primary-foreground/[0.08] text-primary-foreground/65 hover:bg-primary-foreground/[0.08]"
                      }`}
                    >
                      {tab === "pix" && <img src={pixIcon} alt="PIX" className="w-4 h-4 object-contain" />}
                      {tab === "cartao" && <CreditCard className="w-4 h-4" />}
                      {tab === "boleto" && <Barcode className="w-4 h-4" />}
                      <span>{tab === "pix" ? "PIX" : tab === "cartao" ? "Cartão" : "Boleto"}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Conteúdo do Método Selecionado */}
            <div className="p-5 space-y-4">
              {selectedMethod === "pix" && (
                <div className="space-y-4 text-center">
                  {pixLoading ? (
                    <div className="py-10 space-y-3">
                      <Loader2 className="w-8 h-8 animate-spin text-gold mx-auto" />
                      <p className="font-body text-[13px] text-primary-foreground/70">
                        Gerando seu QR Code PIX...
                      </p>
                    </div>
                  ) : pixError ? (
                    <div className="rounded-2xl border border-red-500/30 bg-red-500/10 p-4 space-y-3">
                      <p className="font-body text-[13px] text-red-200">{pixError}</p>
                      <button
                        type="button"
                        onClick={() => void generatePix()}
                        className="px-4 py-2 rounded-xl bg-brand/20 border border-brand/40 text-brand-soft font-body text-[12px] font-semibold"
                      >
                        Tentar novamente
                      </button>
                    </div>
                  ) : pixData?.qr_code ? (
                    <>
                      <div className="inline-flex items-center gap-1.5 rounded-full bg-brand/10 border border-brand/25 px-3.5 py-1 font-body text-[12px] font-semibold text-brand-soft">
                        <Clock className="w-3.5 h-3.5" />
                        {secondsLeft > 0 ? `Expira em ${timerLabel}` : "QR Code expirado"}
                      </div>

                      <div className="bg-white p-4 rounded-3xl inline-block shadow-lg">
                        {pixData.qr_code_base64 ? (
                          <img
                            src={`data:image/png;base64,${pixData.qr_code_base64}`}
                            alt="QR Code PIX"
                            className="w-48 h-48 mx-auto"
                          />
                        ) : (
                          <QRCodeSVG
                            value={pixData.qr_code}
                            size={192}
                            level="M"
                            bgColor="#FFFFFF"
                            fgColor="#1C1C1C"
                          />
                        )}
                      </div>

                      <div className="space-y-2 text-left">
                        <p className="font-body text-[11px] uppercase tracking-wider text-primary-foreground/55 text-center">
                          Ou copie o código PIX Copia e Cola
                        </p>
                        <div className="rounded-2xl bg-black/35 border border-primary-foreground/[0.08] p-3 font-body text-[11px] text-primary-foreground/70 break-all max-h-20 overflow-y-auto">
                          {pixData.qr_code}
                        </div>
                        <button
                          type="button"
                          onClick={() =>
                            handleCopyText(pixData.qr_code!, setCopiedPix, "Código PIX")
                          }
                          className="w-full py-3 rounded-2xl bg-brand hover:bg-brand/90 text-white font-body font-bold text-[13px] flex items-center justify-center gap-2 transition-all shadow-lg"
                        >
                          {copiedPix ? <Check className="w-4 h-4" /> : <Copy className="w-4 h-4" />}
                          {copiedPix ? "Código PIX copiado!" : "Copiar código PIX"}
                        </button>
                      </div>

                      <div className="pt-1 space-y-2">
                        <p className="font-body text-[11px] text-primary-foreground/55 flex items-center justify-center gap-1.5">
                          <Loader2 className="w-3.5 h-3.5 animate-spin text-emerald-400" />
                          Aguardando confirmação automática...
                        </p>
                        <button
                          type="button"
                          onClick={() => void checkPaymentNow(false)}
                          disabled={checkingStatus}
                          className="inline-flex items-center gap-1.5 font-body text-[12px] text-sky-300 hover:underline disabled:opacity-50"
                        >
                          <RefreshCw className={`w-3.5 h-3.5 ${checkingStatus ? "animate-spin" : ""}`} />
                          Já paguei, verificar agora
                        </button>
                      </div>
                    </>
                  ) : null}
                </div>
              )}

              {selectedMethod === "cartao" && (
                <div className="space-y-3">
                  {cardError && (
                    <div className="rounded-2xl border border-red-500/35 bg-red-500/10 p-3 flex items-start gap-2">
                      <AlertCircle className="w-4 h-4 text-red-300 shrink-0 mt-0.5" />
                      <p className="font-body text-[12px] text-red-200 leading-snug">{cardError}</p>
                    </div>
                  )}

                  {cardPendingMessage && (
                    <div className="rounded-2xl border border-amber-500/35 bg-amber-500/10 p-3 space-y-2">
                      <p className="font-body text-[12px] text-amber-200">{cardPendingMessage}</p>
                      <button
                        type="button"
                        onClick={() => void checkPaymentNow(false)}
                        disabled={checkingStatus}
                        className="inline-flex items-center gap-1.5 font-body text-[12px] font-semibold text-amber-300 hover:underline"
                      >
                        <RefreshCw className={`w-3.5 h-3.5 ${checkingStatus ? "animate-spin" : ""}`} />
                        Verificar aprovação
                      </button>
                    </div>
                  )}

                  {brickError ? (
                    <div className="rounded-2xl border border-red-500/30 bg-red-500/10 p-4 text-center space-y-2">
                      <p className="font-body text-[12px] text-red-200">{brickError}</p>
                    </div>
                  ) : (
                    <>
                      {brickLoading && (
                        <div className="py-8 text-center space-y-2">
                          <Loader2 className="w-6 h-6 animate-spin text-gold mx-auto" />
                          <p className="font-body text-[12px] text-primary-foreground/65">
                            Carregando formulário seguro de cartão...
                          </p>
                        </div>
                      )}
                      <div id="mp-card-payment-brick" className="min-h-[120px]" />
                    </>
                  )}
                </div>
              )}

              {selectedMethod === "boleto" && (
                <div className="space-y-4">
                  {!boletoData ? (
                    <form onSubmit={handleGenerateBoleto} className="space-y-3">
                      <div>
                        <label className="font-body text-[11px] uppercase tracking-wider text-primary-foreground/65 block mb-1">
                          Nome completo
                        </label>
                        <input
                          type="text"
                          value={boletoNome}
                          onChange={(e) => setBoletoNome(e.target.value)}
                          placeholder="Seu nome completo"
                          required
                          className="w-full rounded-xl bg-primary-foreground/[0.06] border border-primary-foreground/[0.12] px-3.5 py-2.5 text-primary-foreground font-body text-[13px] focus:outline-none focus:ring-2 focus:ring-brand/30"
                        />
                      </div>
                      <div>
                        <label className="font-body text-[11px] uppercase tracking-wider text-primary-foreground/65 block mb-1">
                          E-mail para o boleto
                        </label>
                        <input
                          type="email"
                          value={boletoEmail}
                          onChange={(e) => setBoletoEmail(e.target.value)}
                          placeholder="seuemail@exemplo.com"
                          required
                          className="w-full rounded-xl bg-primary-foreground/[0.06] border border-primary-foreground/[0.12] px-3.5 py-2.5 text-primary-foreground font-body text-[13px] focus:outline-none focus:ring-2 focus:ring-brand/30"
                        />
                      </div>
                      <div>
                        <label className="font-body text-[11px] uppercase tracking-wider text-primary-foreground/65 block mb-1">
                          CPF
                        </label>
                        <input
                          type="text"
                          inputMode="numeric"
                          value={boletoCpf}
                          onChange={(e) => setBoletoCpf(formatCpfMask(e.target.value))}
                          placeholder="000.000.000-00"
                          required
                          className="w-full rounded-xl bg-primary-foreground/[0.06] border border-primary-foreground/[0.12] px-3.5 py-2.5 text-primary-foreground font-body text-[13px] focus:outline-none focus:ring-2 focus:ring-brand/30"
                        />
                      </div>
                      <button
                        type="submit"
                        disabled={boletoLoading}
                        className="w-full py-3 rounded-2xl bg-brand hover:bg-brand/90 text-white font-body font-bold text-[13px] flex items-center justify-center gap-2 disabled:opacity-50"
                      >
                        {boletoLoading ? (
                          <>
                            <Loader2 className="w-4 h-4 animate-spin" /> Gerando boleto...
                          </>
                        ) : (
                          <>
                            <Barcode className="w-4 h-4" /> Gerar Boleto
                          </>
                        )}
                      </button>
                    </form>
                  ) : (
                    <div className="space-y-3 text-center">
                      <p className="font-body text-[13px] text-emerald-300 font-semibold">
                        Boleto gerado com sucesso!
                      </p>
                      {boletoData.barcode && (
                        <>
                          <div className="rounded-2xl bg-black/35 border border-primary-foreground/[0.08] p-3 font-body text-[12px] text-primary-foreground/80 break-all">
                            {boletoData.barcode}
                          </div>
                          <button
                            type="button"
                            onClick={() =>
                              handleCopyText(boletoData.barcode!, setCopiedBarcode, "Código de barras")
                            }
                            className="w-full py-2.5 rounded-xl bg-primary-foreground/[0.08] hover:bg-primary-foreground/[0.14] text-primary-foreground font-body text-[12px] font-semibold flex items-center justify-center gap-2"
                          >
                            {copiedBarcode ? <Check className="w-4 h-4 text-emerald-400" /> : <Copy className="w-4 h-4" />}
                            {copiedBarcode ? "Copiado!" : "Copiar código de barras"}
                          </button>
                        </>
                      )}
                      {boletoData.boleto_url && (
                        <a
                          href={boletoData.boleto_url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="w-full py-3 rounded-2xl bg-brand hover:bg-brand/90 text-white font-body font-bold text-[13px] inline-flex items-center justify-center gap-2"
                        >
                          <ExternalLink className="w-4 h-4" /> Abrir / Imprimir Boleto PDF
                        </a>
                      )}
                      <button
                        type="button"
                        onClick={() => void checkPaymentNow(false)}
                        disabled={checkingStatus}
                        className="inline-flex items-center gap-1.5 font-body text-[12px] text-sky-300 hover:underline pt-1"
                      >
                        <RefreshCw className={`w-3.5 h-3.5 ${checkingStatus ? "animate-spin" : ""}`} />
                        Verificar compensação
                      </button>
                    </div>
                  )}
                </div>
              )}
            </div>

            <div className="px-5 py-3 border-t border-primary-foreground/[0.06] bg-black/20 flex items-center justify-center gap-1.5 text-[11px] font-body text-primary-foreground/45">
              <ShieldCheck className="w-3.5 h-3.5 text-gold/70" />
              Processado via Mercado Pago · Estúdio Dyoli Godim
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
