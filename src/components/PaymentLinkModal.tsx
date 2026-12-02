import { useEffect, useMemo, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { toast } from "sonner";
import {
  Check,
  Copy,
  CreditCard,
  ExternalLink,
  Link2,
  Loader2,
  RefreshCw,
  Search,
  Trash2,
  X,
} from "lucide-react";
import { parseCurrencyStr } from "@/lib/utils";
import { sendWhatsAppViaApi } from "@/lib/notify-webhook";
import WhatsAppIcon from "@/components/icons/WhatsAppIcon";

interface ClienteItem {
  id: string;
  nome: string;
  whatsapp: string;
}

export interface PaymentLinkInitialClient {
  userId?: string;
  nome: string;
  whatsapp?: string;
  pendingAmount?: number;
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
}

interface PaymentLinkModalProps {
  open: boolean;
  onClose: () => void;
  clientes: ClienteItem[];
  pendingByUserId?: Record<string, number>;
  initialClient?: PaymentLinkInitialClient | null;
  onSynced?: () => void;
}

const formatBRL = (v: number) =>
  (Number(v) || 0).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });

export default function PaymentLinkModal({
  open,
  onClose,
  clientes,
  pendingByUserId = {},
  initialClient,
  onSynced,
}: PaymentLinkModalProps) {
  const [selectedUserId, setSelectedUserId] = useState<string | null>(null);
  const [clienteNome, setClienteNome] = useState("");
  const [whatsapp, setWhatsapp] = useState("");
  const [clientDropdownOpen, setClientDropdownOpen] = useState(false);
  const [descricao, setDescricao] = useState("");
  const [valorInput, setValorInput] = useState("");
  const [allowPix, setAllowPix] = useState(true);
  const [allowCartao, setAllowCartao] = useState(true);
  const [allowBoleto, setAllowBoleto] = useState(false);
  const [generating, setGenerating] = useState(false);
  const [generatedLink, setGeneratedLink] = useState<PaymentLinkRow | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [sendingWppId, setSendingWppId] = useState<string | null>(null);
  const [checkingId, setCheckingId] = useState<string | null>(null);
  const [recentLinks, setRecentLinks] = useState<PaymentLinkRow[]>([]);
  const [loadingLinks, setLoadingLinks] = useState(false);

  const loadRecentLinks = async () => {
    setLoadingLinks(true);
    try {
      const { data } = await (supabase.from as any)("payment_links")
        .select("id,user_id,cliente_nome,whatsapp,descricao,valor,status,init_point,forma_pagamento,valor_abatido,valor_excedente,paid_at,created_at")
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
    setGeneratedLink(null);
    if (initialClient) {
      const validUid =
        initialClient.userId && initialClient.userId !== "admin"
          ? initialClient.userId
          : null;
      setSelectedUserId(validUid);
      setClienteNome(initialClient.nome || "");
      const matched = validUid ? clientes.find((c) => c.id === validUid) : undefined;
      setWhatsapp(initialClient.whatsapp || matched?.whatsapp || "");
      setValorInput(
        initialClient.pendingAmount && initialClient.pendingAmount > 0
          ? initialClient.pendingAmount.toFixed(2).replace(".", ",")
          : "",
      );
      setDescricao("Atendimento / Pagamento");
    } else {
      setSelectedUserId(null);
      setClienteNome("");
      setWhatsapp("");
      setValorInput("");
      setDescricao("");
    }
    void loadRecentLinks();
  }, [open, initialClient]);

  const filteredClientes = useMemo(() => {
    const q = clienteNome.trim().toLowerCase();
    if (!q) return clientes.slice(0, 8);
    return clientes
      .filter(
        (c) =>
          c.nome.toLowerCase().includes(q) ||
          (c.whatsapp || "").replace(/\D/g, "").includes(q.replace(/\D/g, "")),
      )
      .slice(0, 8);
  }, [clientes, clienteNome]);

  const currentPending = useMemo(() => {
    if (selectedUserId && pendingByUserId[selectedUserId] > 0) {
      return pendingByUserId[selectedUserId];
    }
    return 0;
  }, [selectedUserId, pendingByUserId]);

  if (!open) return null;

  const handleSelectCliente = (c: ClienteItem) => {
    setSelectedUserId(c.id);
    setClienteNome(c.nome);
    setWhatsapp(c.whatsapp || "");
    setClientDropdownOpen(false);
  };

  const handleGenerate = async () => {
    const nomeFinal = clienteNome.trim();
    const valorNum = parseCurrencyStr(valorInput);
    if (!nomeFinal) {
      toast.error("Informe o nome do cliente");
      return;
    }
    if (!Number.isFinite(valorNum) || valorNum <= 0) {
      toast.error("Informe um valor válido maior que zero");
      return;
    }
    if (!allowPix && !allowCartao && !allowBoleto) {
      toast.error("Selecione pelo menos uma forma de pagamento");
      return;
    }

    setGenerating(true);
    try {
      const { data, error } = await supabase.functions.invoke("create-payment", {
        body: {
          mode: "payment_link",
          amount: valorNum,
          description: descricao.trim() || "Atendimento / Pagamento",
          user_id: selectedUserId,
          cliente_nome: nomeFinal,
          whatsapp: whatsapp.replace(/\D/g, ""),
          allowed_methods: {
            pix: allowPix,
            cartao: allowCartao,
            boleto: allowBoleto,
          },
        },
      });

      if (error || !data?.ok || !data?.link) {
        toast.error(data?.error || error?.message || "Erro ao gerar link no Mercado Pago");
        return;
      }

      const created = data.link as PaymentLinkRow;
      setGeneratedLink(created);
      setRecentLinks((prev) => [created, ...prev.filter((l) => l.id !== created.id)]);
      toast.success("Link de pagamento gerado!");
    } catch (err: any) {
      console.error("Erro ao gerar link:", err);
      toast.error(err?.message || "Erro ao gerar link de pagamento");
    } finally {
      setGenerating(false);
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

  const handleSendWpp = async (link: PaymentLinkRow) => {
    const num = (link.whatsapp || whatsapp || "").replace(/\D/g, "");
    if (num.length < 10) {
      toast.error("Informe o WhatsApp do cliente para enviar pela API");
      return;
    }
    if (!link.init_point) return;

    setSendingWppId(link.id);
    try {
      const msg = `Olá, ${link.cliente_nome}! 🌸\n\nSegue o link seguro para pagamento de *${formatBRL(link.valor)}* (${link.descricao}) no *Estúdio Dyoli Godim*:\n\n🔗 ${link.init_point}\n\nAssim que confirmar o pagamento, já fica registrado no sistema automaticamente. Qualquer dúvida estou por aqui! 🤍`;
      const res = await sendWhatsAppViaApi(num, msg);
      if (res.ok) {
        toast.success("Link enviado para a cliente no WhatsApp!");
      } else {
        toast.error(res.error || "Não foi possível enviar o link via WhatsApp");
      }
    } finally {
      setSendingWppId(null);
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
              Cliente (cadastrada ou avulsa)
            </label>
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-primary-foreground/45 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={clienteNome}
                onFocus={() => setClientDropdownOpen(true)}
                onChange={(e) => {
                  setClienteNome(e.target.value);
                  setSelectedUserId(null);
                  setClientDropdownOpen(true);
                }}
                placeholder="Digite o nome ou selecione..."
                className="w-full rounded-xl bg-primary-foreground/[0.06] border border-primary-foreground/[0.12] pl-9 pr-3 py-2.5 text-primary-foreground font-body text-[13px] placeholder:text-primary-foreground/45 focus:outline-none focus:ring-2 focus:ring-sky-500/30"
              />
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
                          {c.whatsapp && (
                            <p className="font-body text-[10px] text-primary-foreground/45">{c.whatsapp}</p>
                          )}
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

            {currentPending > 0 && (
              <p className="font-body text-[11px] text-amber-300/90 bg-amber-500/10 border border-amber-500/20 rounded-xl px-3 py-1.5">
                Pendente atual: <strong>{formatBRL(currentPending)}</strong> — ao pagar, o valor abate automaticamente das pendências.
              </p>
            )}
          </div>

          {/* WhatsApp + Valor */}
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="font-body text-[10px] text-primary-foreground/75 uppercase tracking-wider mb-1 block">
                WhatsApp (opcional)
              </label>
              <input
                type="tel"
                value={whatsapp}
                onChange={(e) => setWhatsapp(e.target.value)}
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

          <button
            type="button"
            onClick={handleGenerate}
            disabled={generating}
            className="w-full py-3 rounded-xl bg-sky-500 hover:bg-sky-600 text-white font-body font-semibold text-[13px] flex items-center justify-center gap-2 transition-all disabled:opacity-50 shadow-lg"
          >
            {generating ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin" /> Gerando link...
              </>
            ) : (
              <>
                <CreditCard className="w-4 h-4" /> Gerar Link de Pagamento
              </>
            )}
          </button>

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
                  onClick={() => handleSendWpp(generatedLink)}
                  disabled={sendingWppId === generatedLink.id}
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
                  return (
                    <div
                      key={l.id}
                      className="rounded-xl border border-primary-foreground/[0.08] bg-primary-foreground/[0.03] px-3 py-2.5 space-y-1.5"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="min-w-0">
                          <p className="font-body text-[12px] font-medium text-primary-foreground truncate">
                            {l.cliente_nome}
                          </p>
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

                      {isPaid && Number(l.valor_abatido) > 0 && (
                        <p className="font-body text-[10px] text-emerald-300/80">
                          ✓ Abateu {formatBRL(l.valor_abatido)} do pendente
                          {Number(l.valor_excedente) > 0 ? ` · Excedente ${formatBRL(l.valor_excedente)}` : ""}
                        </p>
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
