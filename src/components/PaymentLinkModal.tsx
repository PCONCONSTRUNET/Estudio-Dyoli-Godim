import { useEffect, useMemo, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { toast } from "sonner";
import {
  Check,
  CheckCircle,
  Copy,
  CreditCard,
  ExternalLink,
  Link2,
  ListChecks,
  Loader2,
  RefreshCw,
  Search,
  Trash2,
  X,
  Zap,
} from "lucide-react";
import { parseCurrencyStr } from "@/lib/utils";
import { sendWhatsAppViaApi } from "@/lib/notify-webhook";
import WhatsAppIcon from "@/components/icons/WhatsAppIcon";

interface ClienteItem {
  id: string;
  nome: string;
  whatsapp: string;
  agendamentoAlias?: boolean;
  viaNome?: string;
}

export interface PendingFaturaOption {
  id: string;
  servico: string;
  data: string; // YYYY-MM-DD
  restante: number;
  valorTotal?: number;
  valorPago?: number;
  isVenda?: boolean;
}

export interface PaymentLinkInitialClient {
  userId?: string;
  nome: string;
  whatsapp?: string;
  pendingAmount?: number;
  targetFaturaIds?: string[];
  initialDescricao?: string;
}

interface PaymentLinkRow {
  id: string;
  user_id: string | null;
  cliente_nome: string;
  whatsapp: string;
  descricao: string;
  valor: number;
  status: string;
  init_point: string | null;
  forma_pagamento: string | null;
  valor_abatido: number;
  valor_excedente: number;
  paid_at: string | null;
  created_at: string;
  preference_id?: string | null;
  is_sinal?: boolean;
  target_invoice_ids?: string[] | null;
}

interface PaymentLinkModalProps {
  open: boolean;
  onClose: () => void;
  clientes: ClienteItem[];
  pendingByUserId?: Record<string, number>;
  pendingFaturasByUserId?: Record<string, PendingFaturaOption[]>;
  initialClient?: PaymentLinkInitialClient | null;
  onSynced?: () => void;
}

const formatBRL = (v: number) =>
  (Number(v) || 0).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });

const formatDateBR = (d?: string) => {
  if (!d || !d.includes("-")) return d || "";
  const [y, m, day] = d.split("-");
  return `${day}/${m}/${y}`;
};

export function formatWhatsappDisplay(raw?: string | null): string {
  let digits = (raw || "").replace(/\D/g, "").replace(/^0+/, "");
  if ((digits.length === 12 || digits.length === 13) && digits.startsWith("55")) {
    digits = digits.slice(2);
  }
  if (digits.length === 11) {
    return `(${digits.slice(0, 2)}) ${digits.slice(2, 7)}-${digits.slice(7)}`;
  }
  if (digits.length === 10) {
    return `(${digits.slice(0, 2)}) ${digits.slice(2, 6)}-${digits.slice(6)}`;
  }
  return raw?.trim() || digits;
}

export function buildPaymentLinkWhatsappMessage(params: {
  clienteNome: string;
  valor: number;
  descricao: string;
  initPoint: string;
}): string {
  const primeiroNome = (params.clienteNome || "cliente").trim().split(/\s+/)[0] || "cliente";
  const desc = (params.descricao || "Atendimento").trim();
  return (
    `Olá, ${primeiroNome}! 🌸\n\n` +
    `Segue o *link de pagamento* referente a *${desc}* no valor de *${formatBRL(params.valor)}* — *Estúdio Dyoli Godim*:\n\n` +
    `🔗 ${params.initPoint}\n\n` +
    `Assim que concluir o pagamento, já fica registrado automaticamente no nosso sistema. Qualquer dúvida estou por aqui! 🤍`
  );
}

export default function PaymentLinkModal({
  open,
  onClose,
  clientes,
  pendingByUserId = {},
  pendingFaturasByUserId,
  initialClient,
  onSynced,
}: PaymentLinkModalProps) {
  const [selectedUserId, setSelectedUserId] = useState<string | null>(null);
  const [clienteNome, setClienteNome] = useState("");
  const [whatsapp, setWhatsapp] = useState("");
  const [whatsappAutoFilled, setWhatsappAutoFilled] = useState(false);
  const [clientDropdownOpen, setClientDropdownOpen] = useState(false);
  const [remoteClientes, setRemoteClientes] = useState<ClienteItem[]>([]);
  const [descricao, setDescricao] = useState("");
  const [isSinal, setIsSinal] = useState(false);
  const [linkScope, setLinkScope] = useState<"geral" | "especifica">("geral");
  const [selectedFaturaIds, setSelectedFaturaIds] = useState<string[]>([]);
  const [fetchedFaturas, setFetchedFaturas] = useState<PendingFaturaOption[]>([]);
  const [valorInput, setValorInput] = useState("");
  const [allowPix, setAllowPix] = useState(true);
  const [allowCartao, setAllowCartao] = useState(true);
  const [allowBoleto, setAllowBoleto] = useState(false);
  const [generating, setGenerating] = useState(false);
  const [sendingDirectWpp, setSendingDirectWpp] = useState(false);
  const [generatedLink, setGeneratedLink] = useState<PaymentLinkRow | null>(null);
  const [generatedSignature, setGeneratedSignature] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [sendingWppId, setSendingWppId] = useState<string | null>(null);
  const [checkingId, setCheckingId] = useState<string | null>(null);
  const [recentLinks, setRecentLinks] = useState<PaymentLinkRow[]>([]);
  const [loadingLinks, setLoadingLinks] = useState(false);

  const loadRecentLinks = async () => {
    setLoadingLinks(true);
    try {
      const { data } = await (supabase.from as any)("payment_links")
        .select("*")
        .neq("status", "cancelado")
        .order("created_at", { ascending: false })
        .limit(15);
      if (data) setRecentLinks(data as PaymentLinkRow[]);
    } catch {
      // ignora silenciosamente se tabela ainda não existir antes da migration
    } finally {
      setLoadingLinks(false);
    }
  };

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setGeneratedLink(null);
    setGeneratedSignature(null);
    setIsSinal(false);
    setFetchedFaturas([]);

    if (initialClient) {
      const validUid =
        initialClient.userId && initialClient.userId !== "admin"
          ? initialClient.userId
          : null;
      const nomeLimpo = (initialClient.nome || "").trim();
      const matched =
        (validUid ? clientes.find((c) => c.id === validUid) : undefined) ||
        (nomeLimpo
          ? clientes.find((c) => c.nome.trim().toLowerCase() === nomeLimpo.toLowerCase())
          : undefined);

      const resolvedUid = validUid || matched?.id || null;
      const resolvedWpp = initialClient.whatsapp || matched?.whatsapp || "";

      setSelectedUserId(resolvedUid);
      setClienteNome(initialClient.nome || "");
      setWhatsapp(formatWhatsappDisplay(resolvedWpp));
      setWhatsappAutoFilled(Boolean(resolvedWpp));
      setValorInput(
        initialClient.pendingAmount && initialClient.pendingAmount > 0
          ? initialClient.pendingAmount.toFixed(2).replace(".", ",")
          : "",
      );
      setDescricao(initialClient.initialDescricao || "Atendimento / Pagamento");
      if (initialClient.targetFaturaIds && initialClient.targetFaturaIds.length > 0) {
        setLinkScope("especifica");
        setSelectedFaturaIds(initialClient.targetFaturaIds);
      } else {
        setLinkScope("geral");
        setSelectedFaturaIds([]);
      }

      // Se o cliente não veio com WhatsApp em memória, tenta buscar diretamente em profiles
      if (!resolvedWpp && (resolvedUid || nomeLimpo)) {
        void (async () => {
          try {
            let query = supabase.from("profiles").select("id, nome, whatsapp").limit(1);
            query = resolvedUid ? query.eq("id", resolvedUid) : query.ilike("nome", nomeLimpo);
            const { data } = await query;
            if (!cancelled && data?.[0]?.whatsapp) {
              setSelectedUserId((cur) => cur || data[0].id);
              setWhatsapp((cur) => cur || formatWhatsappDisplay(data[0].whatsapp));
              setWhatsappAutoFilled(true);
            }
          } catch {
            // ignora erro silenciosamente
          }
        })();
      }
    } else {
      setSelectedUserId(null);
      setClienteNome("");
      setWhatsapp("");
      setWhatsappAutoFilled(false);
      setValorInput("");
      setDescricao("");
      setLinkScope("geral");
      setSelectedFaturaIds([]);
    }
    void loadRecentLinks();

    return () => {
      cancelled = true;
    };
  }, [open, initialClient]);

  // Busca faturas pendentes da cliente quando não fornecidas via prop (ex: modal aberto direto da Agenda)
  useEffect(() => {
    if (!open || !selectedUserId || selectedUserId.startsWith("ag-alias:")) {
      setFetchedFaturas([]);
      return;
    }
    if (pendingFaturasByUserId) {
      setFetchedFaturas([]);
      return;
    }
    let cancelled = false;
    void (async () => {
      try {
        const [{ data: ags }, { data: vds }] = await Promise.all([
          supabase
            .from("agendamentos")
            .select("id, servico, variacao, valor, valor_pago, valor_desconto_credito, status, data_agendamento")
            .eq("user_id", selectedUserId)
            .neq("status", "cancelado")
            .neq("status", "falta")
            .neq("status", "aguardando_pagamento")
            .order("data_agendamento", { ascending: false })
            .limit(30),
          supabase
            .from("vendas")
            .select("id, valor_total, valor_pago, pago, data_venda")
            .eq("cliente_id", selectedUserId)
            .or("pago.eq.false,pago.is.null")
            .limit(20),
        ]);
        if (cancelled) return;
        const list: PendingFaturaOption[] = [];
        for (const a of (ags as any[]) || []) {
          const total = Number(a.valor || 0);
          const pago = Number(a.valor_pago || 0) + Number(a.valor_desconto_credito || 0);
          const restante = Math.round(Math.max(0, total - pago) * 100) / 100;
          if (restante > 0.01) {
            list.push({
              id: String(a.id),
              servico: a.variacao ? `${a.servico} · ${a.variacao}` : String(a.servico || "Atendimento"),
              data: String(a.data_agendamento || ""),
              restante,
              valorTotal: total,
              valorPago: pago,
            });
          }
        }
        for (const v of (vds as any[]) || []) {
          if (v.pago) continue;
          const total = Number(v.valor_total || 0);
          const pago = Number(v.valor_pago || 0);
          const restante = Math.round(Math.max(0, total - pago) * 100) / 100;
          if (restante > 0.01) {
            list.push({
              id: String(v.id),
              servico: "Venda de Produtos",
              data: String(v.data_venda || ""),
              restante,
              valorTotal: total,
              valorPago: pago,
              isVenda: true,
            });
          }
        }
        setFetchedFaturas(list);
      } catch {
        // ignora erro de leitura complementar
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [open, selectedUserId, pendingFaturasByUserId]);

  // Busca remota complementar em profiles caso haja mais clientes além do limite inicial do Admin
  useEffect(() => {
    if (!open) {
      setRemoteClientes([]);
      return;
    }
    const q = clienteNome.trim();
    if (q.length < 2) {
      setRemoteClientes([]);
      return;
    }
    let cancelled = false;
    const timer = setTimeout(async () => {
      try {
        const digits = q.replace(/\D/g, "");
        const baseReq = supabase.from("profiles").select("id, nome, whatsapp");
        const req = (
          digits.length >= 4
            ? baseReq.or(`nome.ilike.%${q}%,whatsapp.ilike.%${digits}%`)
            : baseReq.ilike("nome", `%${q}%`)
        ).limit(10);
        const [{ data: profData }, { data: agData }] = await Promise.all([
          req,
          supabase
            .from("agendamentos")
            .select("user_id, cliente_nome")
            .ilike("cliente_nome", `%${q}%`)
            .limit(10),
        ]);
        if (!cancelled) {
          const list: ClienteItem[] = [];
          const seenNames = new Set(clientes.map((c) => c.nome.trim().toLowerCase()));
          if (Array.isArray(profData)) {
            for (const r of profData as any[]) {
              const nm = String(r.nome || "");
              seenNames.add(nm.trim().toLowerCase());
              list.push({
                id: String(r.id),
                nome: nm,
                whatsapp: String(r.whatsapp || ""),
              });
            }
          }
          if (Array.isArray(agData)) {
            for (const ag of agData as any[]) {
              const nm = String(ag.cliente_nome || "").trim();
              if (!nm || nm === "Registro de Pagamento") continue;
              const key = nm.toLowerCase();
              if (seenNames.has(key)) continue;
              seenNames.add(key);
              const linked = ag.user_id
                ? clientes.find((c) => c.id === ag.user_id) ||
                  list.find((c) => c.id === ag.user_id)
                : undefined;
              list.push({
                id: `ag-alias:${key}`,
                nome: nm,
                whatsapp: linked?.whatsapp || "",
                agendamentoAlias: true,
                viaNome: linked?.nome,
              });
            }
          }
          setRemoteClientes(list);
        }
      } catch {
        // ignora erro de busca complementar
      }
    }, 250);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [open, clienteNome]);

  const allClientes = useMemo(() => {
    const map = new Map<string, ClienteItem>();
    for (const c of clientes) {
      map.set(c.id, c);
    }
    for (const c of remoteClientes) {
      const existing = map.get(c.id);
      map.set(c.id, {
        ...existing,
        ...c,
        id: c.id,
        nome: c.nome || existing?.nome || "",
        whatsapp: c.whatsapp || existing?.whatsapp || "",
      });
    }
    return Array.from(map.values());
  }, [clientes, remoteClientes]);

  const filteredClientes = useMemo(() => {
    const q = clienteNome.trim().toLowerCase();
    if (!q) return allClientes.slice(0, 8);
    const qDigits = q.replace(/\D/g, "");
    return allClientes
      .filter(
        (c) =>
          c.nome.toLowerCase().includes(q) ||
          (qDigits.length > 0 && (c.whatsapp || "").replace(/\D/g, "").includes(qDigits)),
      )
      .slice(0, 8);
  }, [allClientes, clienteNome]);

  const clienteFaturas = useMemo(() => {
    if (!selectedUserId || selectedUserId.startsWith("ag-alias:")) return [];
    const base = pendingFaturasByUserId?.[selectedUserId] ?? fetchedFaturas;
    return [...base]
      .filter((f) => f.restante > 0.01)
      .sort((a, b) => {
        const cmp = (b.data || "").localeCompare(a.data || "");
        if (cmp !== 0) return cmp;
        return a.restante - b.restante;
      });
  }, [selectedUserId, pendingFaturasByUserId, fetchedFaturas]);

  const currentPending = useMemo(() => {
    if (selectedUserId && pendingByUserId[selectedUserId] > 0) {
      return pendingByUserId[selectedUserId];
    }
    if (clienteFaturas.length > 0) {
      return Math.round(clienteFaturas.reduce((s, f) => s + f.restante, 0) * 100) / 100;
    }
    return 0;
  }, [selectedUserId, pendingByUserId, clienteFaturas]);

  const currentPayloadSignature = useMemo(() => {
    const valorNum = parseCurrencyStr(valorInput);
    return JSON.stringify({
      u: selectedUserId || "",
      n: clienteNome.trim(),
      v: Number.isFinite(valorNum) ? valorNum.toFixed(2) : "0",
      d: descricao.trim() || (isSinal ? "Sinal — Atendimento" : "Atendimento / Pagamento"),
      s: isSinal,
      m: linkScope,
      t: linkScope === "especifica" ? [...selectedFaturaIds].sort() : [],
      p: allowPix,
      c: allowCartao,
      b: allowBoleto,
    });
  }, [selectedUserId, clienteNome, valorInput, descricao, isSinal, linkScope, selectedFaturaIds, allowPix, allowCartao, allowBoleto]);

  const activeGeneratedLink =
    generatedLink && generatedLink.init_point && generatedSignature === currentPayloadSignature
      ? generatedLink
      : null;

  if (!open) return null;

  const handleSelectCliente = (c: ClienteItem) => {
    const uid = c.agendamentoAlias ? null : c.id;
    setSelectedUserId(uid);
    setClienteNome(c.nome);
    const formatted = formatWhatsappDisplay(c.whatsapp);
    setWhatsapp(formatted);
    setWhatsappAutoFilled(Boolean((c.whatsapp || "").replace(/\D/g, "")));
    setLinkScope("geral");
    setSelectedFaturaIds([]);
    setClientDropdownOpen(false);
  };

  const applyFaturaSelection = (nextIds: string[]) => {
    setSelectedFaturaIds(nextIds);
    const selected = clienteFaturas.filter((f) => nextIds.includes(f.id));
    if (selected.length > 0) {
      const soma = Math.round(selected.reduce((s, f) => s + f.restante, 0) * 100) / 100;
      setValorInput(soma.toFixed(2).replace(".", ","));
      setDescricao(selected.map((f) => f.servico).join(", "));
    }
  };

  const createOrReusePaymentLink = async (): Promise<{ link: PaymentLinkRow; reused: boolean } | null> => {
    const nomeFinal = clienteNome.trim();
    const valorNum = parseCurrencyStr(valorInput);
    if (!nomeFinal) {
      toast.error("Informe o nome do cliente");
      return null;
    }
    if (!isSinal && linkScope === "especifica" && clienteFaturas.length > 0 && selectedFaturaIds.length === 0) {
      toast.error("Selecione ao menos uma fatura para este link ou mude para Geral");
      return null;
    }
    if (!Number.isFinite(valorNum) || valorNum <= 0) {
      toast.error("Informe um valor válido maior que zero");
      return null;
    }
    if (!allowPix && !allowCartao && !allowBoleto) {
      toast.error("Selecione pelo menos uma forma de pagamento");
      return null;
    }

    if (activeGeneratedLink) {
      return { link: activeGeneratedLink, reused: true };
    }

    setGenerating(true);
    try {
      const targetIdsToSend =
        !isSinal && linkScope === "especifica" && selectedFaturaIds.length > 0
          ? selectedFaturaIds
          : null;

      const { data, error } = await supabase.functions.invoke("create-payment", {
        body: {
          mode: "payment_link",
          amount: valorNum,
          description: descricao.trim() || (isSinal ? "Sinal — Atendimento" : "Atendimento / Pagamento"),
          user_id: selectedUserId && !selectedUserId.startsWith("ag-alias:") ? selectedUserId : null,
          cliente_nome: nomeFinal,
          whatsapp: whatsapp.replace(/\D/g, ""),
          is_sinal: isSinal,
          target_invoice_ids: targetIdsToSend,
          allowed_methods: {
            pix: allowPix,
            cartao: allowCartao,
            boleto: allowBoleto,
          },
        },
      });

      if (error || !data?.ok || !data?.link) {
        toast.error(data?.error || error?.message || "Erro ao gerar link no Mercado Pago");
        return null;
      }

      const created = data.link as PaymentLinkRow;
      setGeneratedLink(created);
      setGeneratedSignature(currentPayloadSignature);
      setRecentLinks((prev) => [created, ...prev.filter((l) => l.id !== created.id)]);
      if (created.user_id && created.user_id !== selectedUserId) {
        setSelectedUserId(created.user_id);
        onSynced?.();
      }
      return { link: created, reused: false };
    } catch (err: any) {
      console.error("Erro ao gerar link:", err);
      toast.error(err?.message || "Erro ao gerar link de pagamento");
      return null;
    } finally {
      setGenerating(false);
    }
  };

  const handleGenerate = async () => {
    const result = await createOrReusePaymentLink();
    if (result) {
      toast.success(result.reused ? "Este link já está pronto logo abaixo!" : "Link de pagamento gerado!");
    }
  };

  const handleCopy = async (id: string, url?: string | null) => {
    if (!url) return;
    try {
      await navigator.clipboard.writeText(url);
      setCopiedId(id);
      toast.success("Link copiado!");
      setTimeout(() => setCopiedId((cur) => (cur === id ? null : cur)), 2000);
    } catch {
      toast.error("Não foi possível copiar automaticamente");
    }
  };

  const handleSendWpp = async (link: PaymentLinkRow, overrideWhatsapp?: string) => {
    const rawNum = overrideWhatsapp !== undefined ? overrideWhatsapp : link.whatsapp || whatsapp;
    const num = (rawNum || "").replace(/\D/g, "");
    if (num.length < 10) {
      toast.error("Informe o WhatsApp do cliente para enviar pela API");
      return false;
    }
    if (!link.init_point) return false;

    setSendingWppId(link.id);
    try {
      // Atualiza o WhatsApp salvo no registro caso tenha sido editado manualmente após gerar
      if (num !== (link.whatsapp || "").replace(/\D/g, "")) {
        void (supabase.from as any)("payment_links")
          .update({ whatsapp: num })
          .eq("id", link.id);
        setRecentLinks((prev) =>
          prev.map((l) => (l.id === link.id ? { ...l, whatsapp: num } : l)),
        );
        if (generatedLink?.id === link.id) {
          setGeneratedLink((cur) => (cur ? { ...cur, whatsapp: num } : cur));
        }
      }

      const msg = buildPaymentLinkWhatsappMessage({
        clienteNome: link.cliente_nome,
        valor: link.valor,
        descricao: link.descricao,
        initPoint: link.init_point,
      });
      const res = await sendWhatsAppViaApi(num, msg);
      if (res.ok) {
        toast.success("Link enviado para a cliente no WhatsApp!");
        return true;
      } else {
        toast.error(res.error || "Não foi possível enviar o link via WhatsApp");
        return false;
      }
    } finally {
      setSendingWppId(null);
    }
  };

  const handleGenerateAndSendWpp = async () => {
    const numDigits = whatsapp.replace(/\D/g, "");
    if (numDigits.length < 10) {
      toast.error("Informe o WhatsApp do cliente para enviar pela API");
      return;
    }

    setSendingDirectWpp(true);
    try {
      const result = await createOrReusePaymentLink();
      if (!result) return;
      await handleSendWpp(result.link, numDigits);
    } finally {
      setSendingDirectWpp(false);
    }
  };

  const handleCheckStatus = async (link: PaymentLinkRow) => {
    setCheckingId(link.id);
    try {
      const { data, error } = await supabase.functions.invoke("check-payment", {
        body: { payment_link_id: link.id },
      });
      if (error) {
        toast.error(error.message || "Erro ao consultar Mercado Pago");
        return;
      }
      if (data?.paid) {
        toast.success("Pagamento confirmado e registrado no sistema!");
        if (data.link) {
          setRecentLinks((prev) => prev.map((l) => (l.id === link.id ? data.link : l)));
          if (generatedLink?.id === link.id) setGeneratedLink(data.link);
        } else {
          void loadRecentLinks();
        }
        onSynced?.();
      } else {
        toast.info("Pagamento ainda não aprovado no Mercado Pago.");
      }
    } finally {
      setCheckingId(null);
    }
  };

  const handleCancelLink = async (id: string) => {
    await (supabase.from as any)("payment_links")
      .update({ status: "cancelado" })
      .eq("id", id);
    setRecentLinks((prev) => prev.filter((l) => l.id !== id));
    if (generatedLink?.id === id) setGeneratedLink(null);
    toast.success("Link removido");
  };

  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center p-0 sm:p-4">
      <div className="absolute inset-0 bg-black/70 backdrop-blur-sm" onClick={() => !generating && onClose()} />
      <div className="relative w-full sm:max-w-md max-h-[90dvh] rounded-t-3xl sm:rounded-3xl border border-primary-foreground/[0.12] bg-charcoal shadow-2xl overflow-hidden flex flex-col">
        {/* Header */}
        <div className="flex items-center justify-between px-5 py-4 border-b border-primary-foreground/[0.08]">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-full bg-sky-500/15 border border-sky-500/30 flex items-center justify-center">
              <Link2 className="w-4 h-4 text-sky-400" />
            </div>
            <div>
              <h3 className="font-heading text-[15px] font-semibold text-primary-foreground">
                Link de Pagamento (Mercado Pago)
              </h3>
              <p className="font-body text-[11px] text-primary-foreground/55">
                Abate automaticamente se houver saldo pendente
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => !generating && onClose()}
            className="p-1.5 rounded-full hover:bg-primary-foreground/[0.08] text-primary-foreground/60"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="overflow-y-auto px-5 py-4 space-y-4">
          {/* Cliente */}
          <div className="relative space-y-1.5">
            <label className="font-body text-[10px] text-primary-foreground/75 uppercase tracking-wider block">
              Cliente (cadastrada ou nova)
            </label>
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-primary-foreground/45 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={clienteNome}
                onFocus={() => setClientDropdownOpen(true)}
                onBlur={() => {
                  // Se digitou exatamente o nome de uma cliente sem clicar no dropdown, preenche automático
                  if (!selectedUserId && clienteNome.trim()) {
                    const exact = allClientes.find(
                      (c) => c.nome.trim().toLowerCase() === clienteNome.trim().toLowerCase(),
                    );
                    if (exact) {
                      handleSelectCliente(exact);
                    }
                  }
                }}
                onChange={(e) => {
                  const val = e.target.value;
                  setClienteNome(val);
                  setSelectedUserId(null);
                  setWhatsappAutoFilled(false);
                  if (!val.trim()) {
                    setWhatsapp("");
                  }
                  setClientDropdownOpen(true);
                }}
                placeholder="Digite o nome ou selecione..."
                className="w-full rounded-xl bg-primary-foreground/[0.06] border border-primary-foreground/[0.12] pl-9 pr-8 py-2.5 text-primary-foreground font-body text-[13px] placeholder:text-primary-foreground/45 focus:outline-none focus:ring-2 focus:ring-sky-500/30"
              />
              {clienteNome && (
                <button
                  type="button"
                  aria-label="Limpar cliente"
                  onClick={() => {
                    setSelectedUserId(null);
                    setClienteNome("");
                    setWhatsapp("");
                    setWhatsappAutoFilled(false);
                    setClientDropdownOpen(true);
                  }}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-primary-foreground/45 hover:text-primary-foreground/80"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>

            {clientDropdownOpen && filteredClientes.length > 0 && (
              <>
                <div className="fixed inset-0 z-10" onClick={() => setClientDropdownOpen(false)} />
                <div className="absolute z-20 left-0 right-0 mt-1 max-h-44 overflow-y-auto rounded-2xl border border-gold/20 bg-charcoal shadow-2xl">
                  {filteredClientes.map((c) => {
                    const pend = pendingByUserId[c.id] || 0;
                    return (
                      <button
                        key={c.id}
                        type="button"
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => handleSelectCliente(c)}
                        className="w-full text-left px-3.5 py-2.5 hover:bg-gold/10 flex items-center justify-between gap-2 border-b border-primary-foreground/[0.04] last:border-b-0"
                      >
                        <div className="min-w-0">
                          <p className="font-body text-[12px] font-medium text-primary-foreground truncate">{c.nome}</p>
                          <p className="font-body text-[10px] text-primary-foreground/45 truncate">
                            {c.whatsapp ? formatWhatsappDisplay(c.whatsapp) : "Sem WhatsApp cadastrado"}
                            {c.agendamentoAlias
                              ? ` · Do agendamento${c.viaNome ? ` (via ${c.viaNome})` : ""}`
                              : ""}
                          </p>
                        </div>
                        {pend > 0 && (
                          <span className="shrink-0 rounded-full bg-amber-500/15 border border-amber-500/30 px-2 py-0.5 font-body text-[10px] font-semibold text-amber-300">
                            Pend. {formatBRL(pend)}
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>
              </>
            )}

            {!selectedUserId && clienteNome.trim().length >= 2 && !clientDropdownOpen && (
              <p className="font-body text-[11px] text-sky-300/90 bg-sky-500/10 border border-sky-500/20 rounded-xl px-3 py-1.5">
                Novo cadastro — ao gerar o link, a cliente será salva com este nome e WhatsApp.
              </p>
            )}

            {currentPending > 0 && !isSinal && clienteFaturas.length === 0 && (
              <p className="font-body text-[11px] text-amber-300/90 bg-amber-500/10 border border-amber-500/20 rounded-xl px-3 py-1.5">
                Pendente atual: <strong>{formatBRL(currentPending)}</strong> — ao pagar, o valor abate automaticamente das pendências.
              </p>
            )}
          </div>

          {/* Seletor de Fatura: Geral (Sistema) vs Por Fatura (ex: serviço de agora) */}
          {clienteFaturas.length > 0 && !isSinal && (
            <div className="space-y-2.5 rounded-2xl border border-primary-foreground/[0.08] bg-primary-foreground/[0.02] p-3">
              <div className="flex items-center justify-between gap-2">
                <p className="font-body text-[10px] uppercase tracking-wider text-primary-foreground/75 font-semibold">
                  Qual fatura este link vai quitar?
                </p>
                <span className="font-body text-[10px] text-amber-300 font-semibold">
                  Devendo: {formatBRL(currentPending)}
                </span>
              </div>

              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setLinkScope("geral");
                    setSelectedFaturaIds([]);
                    if (currentPending > 0) {
                      setValorInput(currentPending.toFixed(2).replace(".", ","));
                    }
                    setDescricao("Atendimento / Pagamento");
                  }}
                  className={`flex items-center justify-center gap-1.5 rounded-xl border px-2.5 py-2 font-body text-[11px] font-semibold transition-all ${
                    linkScope === "geral"
                      ? "bg-gold/15 border-gold/55 text-gold"
                      : "bg-primary-foreground/[0.03] border-primary-foreground/[0.08] text-primary-foreground/65 hover:text-primary-foreground"
                  }`}
                >
                  <Zap className="w-3.5 h-3.5" />
                  <span>Geral (Todas)</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setLinkScope("especifica");
                    if (selectedFaturaIds.length === 0 && clienteFaturas.length > 0) {
                      applyFaturaSelection([clienteFaturas[0].id]);
                    }
                  }}
                  className={`flex items-center justify-center gap-1.5 rounded-xl border px-2.5 py-2 font-body text-[11px] font-semibold transition-all ${
                    linkScope === "especifica"
                      ? "bg-amber-500/20 border-amber-400/60 text-amber-200"
                      : "bg-primary-foreground/[0.03] border-primary-foreground/[0.08] text-primary-foreground/65 hover:text-primary-foreground"
                  }`}
                >
                  <ListChecks className="w-3.5 h-3.5" />
                  <span>Por Fatura</span>
                </button>
              </div>

              {linkScope === "geral" ? (
                <p className="font-body text-[10px] text-primary-foreground/55 leading-snug">
                  Abate automaticamente nas pendências do sistema ao confirmar o pagamento.
                </p>
              ) : (
                <div className="space-y-1.5 max-h-36 overflow-y-auto pr-0.5">
                  {clienteFaturas.map((f) => {
                    const isSel = selectedFaturaIds.includes(f.id);
                    return (
                      <button
                        key={f.id}
                        type="button"
                        onClick={() => {
                          const next = isSel
                            ? selectedFaturaIds.filter((fid) => fid !== f.id)
                            : [...selectedFaturaIds, f.id];
                          applyFaturaSelection(next);
                        }}
                        className={`w-full flex items-center justify-between gap-2 rounded-xl border px-3 py-2 text-left transition-all ${
                          isSel
                            ? "bg-amber-500/20 border-amber-400/70"
                            : "bg-primary-foreground/[0.03] border-primary-foreground/[0.07] hover:border-primary-foreground/20"
                        }`}
                      >
                        <div className="min-w-0 flex-1">
                          <p className={`font-body text-[11px] font-medium truncate ${isSel ? "text-amber-200" : "text-primary-foreground"}`}>
                            {f.servico}
                          </p>
                          <p className="font-body text-[10px] text-primary-foreground/55">
                            {formatDateBR(f.data)}
                            {f.valorPago && f.valorPago > 0 ? ` · já pago ${formatBRL(f.valorPago)}` : ""}
                          </p>
                        </div>
                        <div className="flex items-center gap-2 shrink-0">
                          <span className="font-heading text-[12px] font-bold text-amber-300">
                            {formatBRL(f.restante)}
                          </span>
                          <span
                            className={`w-4 h-4 rounded-full border flex items-center justify-center ${
                              isSel ? "bg-emerald-500 border-emerald-400" : "border-primary-foreground/30"
                            }`}
                          >
                            {isSel && <CheckCircle className="w-3 h-3 text-white" />}
                          </span>
                        </div>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {/* Sinal -> Carteira da cliente */}
          <div
            className={`rounded-2xl border px-3.5 py-2.5 transition-all ${
              isSinal
                ? "border-amber-500/45 bg-amber-500/[0.1]"
                : "border-primary-foreground/[0.08] bg-primary-foreground/[0.03]"
            }`}
          >
            <div className="flex items-center justify-between gap-3">
              <div className="min-w-0">
                <p className={`font-body text-[12px] font-semibold ${isSinal ? "text-amber-300" : "text-primary-foreground/85"}`}>
                  É um Sinal? (Entra na carteira)
                </p>
                <p className="font-body text-[10px] text-primary-foreground/55 leading-snug">
                  {isSinal
                    ? "Ao pagar, entra no saldo da cliente e desconta automático no próximo serviço manual."
                    : "Ative se for sinal/reserva para acumular na carteira da cliente."}
                </p>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={isSinal}
                aria-label="Marcar como Sinal"
                onClick={() => {
                  const next = !isSinal;
                  setIsSinal(next);
                  const clean = descricao.trim();
                  if (next) {
                    if (!clean || clean === "Atendimento / Pagamento") {
                      setDescricao("Sinal — Atendimento");
                    } else if (!/\b(sinal|reserva|entrada|adiantamento)\b/i.test(clean)) {
                      setDescricao(`Sinal — ${clean}`);
                    }
                  } else if (/^sinal\s*[—:-]?\s*/i.test(clean)) {
                    setDescricao(clean.replace(/^sinal\s*[—:-]?\s*/i, "").trim());
                  }
                }}
                className={`shrink-0 w-10 h-6 rounded-full relative transition-colors ${
                  isSinal ? "bg-amber-400" : "bg-primary-foreground/15"
                }`}
              >
                <span
                  className={`absolute top-0.5 w-5 h-5 rounded-full bg-charcoal shadow transition-all ${
                    isSinal ? "left-4" : "left-0.5"
                  }`}
                />
              </button>
            </div>
          </div>

          {/* WhatsApp + Valor */}
          <div className="grid grid-cols-2 gap-3">
            <div>
              <div className="flex items-center justify-between gap-1 mb-1">
                <label className="font-body text-[10px] text-primary-foreground/75 uppercase tracking-wider block">
                  WhatsApp
                </label>
                {whatsappAutoFilled && whatsapp.replace(/\D/g, "").length >= 10 ? (
                  <span className="font-body text-[9px] text-emerald-400">✓ do cadastro</span>
                ) : selectedUserId && !whatsapp.replace(/\D/g, "") ? (
                  <span className="font-body text-[9px] text-amber-300/80">sem número</span>
                ) : null}
              </div>
              <input
                type="tel"
                value={whatsapp}
                onChange={(e) => {
                  setWhatsapp(e.target.value);
                  setWhatsappAutoFilled(false);
                }}
                placeholder="(48) 99999-9999"
                className="w-full rounded-xl bg-primary-foreground/[0.06] border border-primary-foreground/[0.12] px-3 py-2.5 text-primary-foreground font-body text-[13px] placeholder:text-primary-foreground/40 focus:outline-none focus:ring-2 focus:ring-sky-500/30"
              />
            </div>
            <div>
              <label className="font-body text-[10px] text-primary-foreground/75 uppercase tracking-wider mb-1 block">
                Valor do link (R$)
              </label>
              <input
                type="text"
                inputMode="decimal"
                value={valorInput}
                onChange={(e) => setValorInput(e.target.value)}
                placeholder="Ex: 200,00"
                className="w-full rounded-xl bg-primary-foreground/[0.06] border border-primary-foreground/[0.12] px-3 py-2.5 text-primary-foreground font-heading text-[15px] font-bold placeholder:text-primary-foreground/40 focus:outline-none focus:ring-2 focus:ring-sky-500/30"
              />
            </div>
          </div>

          {/* Serviço / Descrição */}
          <div>
            <label className="font-body text-[10px] text-primary-foreground/75 uppercase tracking-wider mb-1 block">
              Serviço / Descrição
            </label>
            <input
              type="text"
              value={descricao}
              onChange={(e) => setDescricao(e.target.value)}
              placeholder="Ex: Micropigmentação, Sinal, Pagamento parcial..."
              className="w-full rounded-xl bg-primary-foreground/[0.06] border border-primary-foreground/[0.12] px-3 py-2.5 text-primary-foreground font-body text-[13px] placeholder:text-primary-foreground/40 focus:outline-none focus:ring-2 focus:ring-sky-500/30"
            />
            <p className="font-body text-[10px] text-primary-foreground/45 mt-1">
              Ao confirmar o pagamento, a assistente avisa a cliente no WhatsApp automaticamente.
            </p>
          </div>

          {/* Meios aceitos */}
          <div>
            <label className="font-body text-[10px] text-primary-foreground/75 uppercase tracking-wider mb-1.5 block">
              Formas liberadas no link
            </label>
            <div className="flex gap-2">
              {[
                { label: "PIX", active: allowPix, toggle: () => setAllowPix((v) => !v) },
                { label: "Cartão", active: allowCartao, toggle: () => setAllowCartao((v) => !v) },
                { label: "Boleto", active: allowBoleto, toggle: () => setAllowBoleto((v) => !v) },
              ].map((m) => (
                <button
                  key={m.label}
                  type="button"
                  onClick={m.toggle}
                  className={`flex-1 py-2 rounded-xl border font-body text-[12px] font-medium transition-all ${
                    m.active
                      ? "bg-sky-500/20 border-sky-500/50 text-sky-300"
                      : "bg-primary-foreground/[0.04] border-primary-foreground/[0.08] text-primary-foreground/50"
                  }`}
                >
                  {m.active ? "✓ " : ""}
                  {m.label}
                </button>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <button
              type="button"
              onClick={handleGenerate}
              disabled={generating || sendingDirectWpp}
              className="w-full py-3 px-3 rounded-xl bg-sky-500 hover:bg-sky-600 text-white font-body font-semibold text-[12px] flex items-center justify-center gap-2 transition-all disabled:opacity-50 shadow-lg"
            >
              {generating && !sendingDirectWpp ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" /> Gerando...
                </>
              ) : (
                <>
                  <CreditCard className="w-4 h-4" /> Gerar Link
                </>
              )}
            </button>

            <button
              type="button"
              onClick={handleGenerateAndSendWpp}
              disabled={generating || sendingDirectWpp || sendingWppId === activeGeneratedLink?.id}
              className="w-full py-3 px-3 rounded-xl bg-green-600 hover:bg-green-700 text-white font-body font-semibold text-[12px] flex items-center justify-center gap-2 transition-all disabled:opacity-50 shadow-lg"
            >
              {sendingDirectWpp || (activeGeneratedLink && sendingWppId === activeGeneratedLink.id) ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" /> Enviando...
                </>
              ) : (
                <>
                  <WhatsAppIcon className="w-4 h-4" />{" "}
                  {activeGeneratedLink ? "Enviar Link no WhatsApp" : "Gerar e Enviar WhatsApp"}
                </>
              )}
            </button>
          </div>

          {/* Link recém-gerado */}
          {generatedLink && generatedLink.init_point && (
            <div className="rounded-2xl border border-emerald-500/30 bg-emerald-500/[0.08] p-3.5 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <p className="font-body text-[12px] font-semibold text-emerald-300">
                  Link pronto · {formatBRL(generatedLink.valor)}
                </p>
                <a
                  href={generatedLink.init_point}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 font-body text-[11px] text-sky-300 hover:underline"
                >
                  Abrir <ExternalLink className="w-3 h-3" />
                </a>
              </div>
              <p className="font-body text-[11px] text-primary-foreground/70 break-all bg-black/25 rounded-lg p-2">
                {generatedLink.init_point}
              </p>
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => handleCopy(generatedLink.id, generatedLink.init_point)}
                  className="flex-1 py-2 rounded-xl bg-primary-foreground/[0.08] hover:bg-primary-foreground/[0.14] text-primary-foreground font-body text-[12px] font-medium flex items-center justify-center gap-1.5"
                >
                  {copiedId === generatedLink.id ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                  {copiedId === generatedLink.id ? "Copiado!" : "Copiar link"}
                </button>
                <button
                  type="button"
                  onClick={() => handleSendWpp(generatedLink, whatsapp)}
                  disabled={sendingWppId === generatedLink.id || sendingDirectWpp}
                  className="flex-1 py-2 rounded-xl bg-green-500/20 border border-green-500/40 hover:bg-green-500/30 text-green-300 font-body text-[12px] font-medium flex items-center justify-center gap-1.5 disabled:opacity-50"
                >
                  {sendingWppId === generatedLink.id ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <WhatsAppIcon className="w-3.5 h-3.5" />
                  )}
                  Enviar WhatsApp
                </button>
              </div>
            </div>
          )}

          {/* Links recentes */}
          <div className="pt-2 border-t border-primary-foreground/[0.08] space-y-2">
            <div className="flex items-center justify-between">
              <p className="font-body text-[10px] uppercase tracking-wider text-primary-foreground/60">
                Links recentes
              </p>
              <button
                type="button"
                onClick={() => void loadRecentLinks()}
                disabled={loadingLinks}
                className="inline-flex items-center gap-1 font-body text-[11px] text-primary-foreground/60 hover:text-gold"
              >
                <RefreshCw className={`w-3 h-3 ${loadingLinks ? "animate-spin" : ""}`} />
                Atualizar
              </button>
            </div>

            {recentLinks.length === 0 ? (
              <p className="font-body text-[12px] text-primary-foreground/40 text-center py-3">
                Nenhum link gerado ainda.
              </p>
            ) : (
              <div className="space-y-2 max-h-52 overflow-y-auto pr-0.5">
                {recentLinks.map((l) => {
                  const isPaid = l.status === "pago";
                  const linkIsSinal =
                    Boolean(l.is_sinal) || String(l.preference_id || "").includes("|sinal");
                  return (
                    <div
                      key={l.id}
                      className="rounded-xl border border-primary-foreground/[0.08] bg-primary-foreground/[0.03] px-3 py-2.5 space-y-1.5"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5 min-w-0">
                            <p className="font-body text-[12px] font-medium text-primary-foreground truncate">
                              {l.cliente_nome}
                            </p>
                            {linkIsSinal && (
                              <span className="shrink-0 rounded-full bg-blue-500/15 border border-blue-500/30 px-1.5 py-0.5 font-body text-[8px] font-bold uppercase text-blue-300">
                                Sinal
                              </span>
                            )}
                            {!linkIsSinal && Array.isArray(l.target_invoice_ids) && l.target_invoice_ids.length > 0 && (
                              <span className="shrink-0 rounded-full bg-amber-500/15 border border-amber-500/30 px-1.5 py-0.5 font-body text-[8px] font-bold uppercase text-amber-300">
                                Fatura
                              </span>
                            )}
                          </div>
                          <p className="font-body text-[10px] text-primary-foreground/55 truncate">
                            {l.descricao}
                          </p>
                        </div>
                        <div className="text-right shrink-0">
                          <p className="font-heading text-[13px] font-bold text-gold">
                            {formatBRL(l.valor)}
                          </p>
                          <span
                            className={`inline-block rounded-full px-2 py-0.5 font-body text-[9px] font-bold uppercase ${
                              isPaid
                                ? "bg-emerald-500/15 text-emerald-300 border border-emerald-500/30"
                                : "bg-amber-500/15 text-amber-300 border border-amber-500/30"
                            }`}
                          >
                            {isPaid ? "Pago" : "Pendente"}
                          </span>
                        </div>
                      </div>

                      {isPaid && linkIsSinal ? (
                        <p className="font-body text-[10px] text-blue-300/90">
                          💳 {formatBRL(l.valor)} adicionado à carteira da cliente
                        </p>
                      ) : (
                        isPaid &&
                        Number(l.valor_abatido) > 0 && (
                          <p className="font-body text-[10px] text-emerald-300/80">
                            ✓ Abateu {formatBRL(l.valor_abatido)} do pendente
                            {Number(l.valor_excedente) > 0 ? ` · Excedente ${formatBRL(l.valor_excedente)}` : ""}
                          </p>
                        )
                      )}

                      {!isPaid && l.init_point && (
                        <div className="flex items-center gap-1.5 pt-1">
                          <button
                            type="button"
                            onClick={() => handleCopy(l.id, l.init_point)}
                            className="px-2.5 py-1 rounded-lg bg-primary-foreground/[0.06] hover:bg-primary-foreground/[0.12] text-primary-foreground/85 font-body text-[10px] inline-flex items-center gap-1"
                          >
                            <Copy className="w-3 h-3" /> Copiar
                          </button>
                          <button
                            type="button"
                            onClick={() => handleSendWpp(l)}
                            disabled={sendingWppId === l.id}
                            className="px-2.5 py-1 rounded-lg bg-green-500/15 hover:bg-green-500/25 text-green-300 font-body text-[10px] inline-flex items-center gap-1 disabled:opacity-50"
                          >
                            <WhatsAppIcon className="w-3 h-3" /> WhatsApp
                          </button>
                          <button
                            type="button"
                            onClick={() => handleCheckStatus(l)}
                            disabled={checkingId === l.id}
                            className="px-2.5 py-1 rounded-lg bg-sky-500/15 hover:bg-sky-500/25 text-sky-300 font-body text-[10px] inline-flex items-center gap-1 disabled:opacity-50"
                          >
                            <RefreshCw className={`w-3 h-3 ${checkingId === l.id ? "animate-spin" : ""}`} />
                            Verificar
                          </button>
                          <button
                            type="button"
                            onClick={() => handleCancelLink(l.id)}
                            className="ml-auto p-1 rounded-lg text-red-400/70 hover:text-red-300 hover:bg-red-500/10"
                            title="Cancelar link"
                          >
                            <Trash2 className="w-3 h-3" />
                          </button>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
