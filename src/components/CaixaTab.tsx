import { CORTE_CORRECAO_ISO } from "@/lib/faturas";
import { fetchAllRows } from "@/lib/fetch-all";
import { parseCurrencyStr } from "@/lib/utils";
import { useState, useMemo, useEffect } from "react";
import {
 Calendar,
 Wallet,
 Settings,
 ChevronLeft,
 ChevronRight,
 Sparkles,
 CheckCircle2,
 Clock,
 Info,
 Calculator,
 TrendingUp,
 Pencil,
 Check,
 X,
 Plus,
 ArrowUp,
 ArrowDown,
 DollarSign,
 FileText,
 CreditCard,
 Banknote
} from "lucide-react";
import pixIcon from "@/assets/pix-icon.png";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Calendar as CalendarPicker } from "@/components/ui/calendar";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { ptBR } from "date-fns/locale";
import NovaTransacaoModal from "@/components/NovaTransacaoModal";
import {
 calculateCommission,
 calculateDailyClosing,
 CaixaMovimentacao,
 normalizePaymentMethod,
 getCommissionHistory,
 saveNewCommissionRate,
 getCommissionRateForDate,
 CommissionHistoryEntry,
} from "@/lib/caixa";

const ALL_TIME_CACHE_TTL_MS = 120_000;
let allTimeCaixaCache: {
  fetchedAt: number;
  movs: CaixaMovimentacao[];
  desp: { valor: number; pago: boolean }[];
  ajuste: number | null;
} | null = null;

interface Agendamento {
 id: string;
 servico: string;
 variacao: string | null;
 data_agendamento: string;
 horario: string;
 valor: number;
 valor_pago: number | null;
 valor_troco: number | null;
 valor_gorjeta: number | null;
 valor_credito: number | null;
 valor_desconto_credito?: number | null;
 status: string;
 created_at: string;
 user_id: string;
 cliente_nome: string | null;
 observacao?: string | null;
 forma_pagamento?: string | null;
}

interface Props {
 agendamentos: Agendamento[];
 getClientName: (userId: string, clienteNome?: string | null) => string;
}

type FilterPeriod = "hoje" | "semana" | "mes" | "personalizado";

const formatCurrency = (v: number) => `R$ ${v.toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const formatDateShort = (d: string) =>
 new Date(d + "T12:00:00").toLocaleDateString("pt-BR", { day: "2-digit", month: "short" });

const CaixaTab = ({ agendamentos, getClientName }: Props) => {
 const [modalConfig, setModalConfig] = useState<{open: boolean, tab: "entrada"|"saida"}>({open: false, tab: "entrada"});
 const [caixaDate, setCaixaDate] = useState(new Date(new Date().getTime() - new Date().getTimezoneOffset() * 60000).toISOString().split("T")[0]);

 // Saldo físico manual
 const [saldoFisicoManual, setSaldoFisicoManual] = useState<number | null>(null);
 const [editingSaldo, setEditingSaldo] = useState(false);
 const [tempSaldo, setTempSaldo] = useState("");
 const [savingSaldo, setSavingSaldo] = useState(false);
 const [period, setPeriod] = useState<FilterPeriod>("mes");
 const [customStart, setCustomStart] = useState("");
 const [customEnd, setCustomEnd] = useState("");

 const [comissaoPct, setComissaoPct] = useState(() => {
 const saved = localStorage.getItem("dyoli_comissao_pct");
 return saved ? Number(saved) : 40;
 });
 const [comissaoHistory, setComissaoHistory] = useState<CommissionHistoryEntry[]>(() => {
   return getCommissionHistory(Number(localStorage.getItem("dyoli_comissao_pct")) || 40);
 });
 const [editingComissao, setEditingComissao] = useState(false);
 const [tempComissao, setTempComissao] = useState(comissaoPct.toString());

 const saveComissao = () => {
 const v = Math.min(100, Math.max(0, Number(tempComissao) || 0));
 setComissaoPct(v);
 const updatedHistory = saveNewCommissionRate(v, caixaDate, comissaoHistory);
 setComissaoHistory(updatedHistory);
 setEditingComissao(false);
 toast.success(`Comissão atualizada para ${v}% a partir de hoje!`);
 };

 // Dia de corte do ciclo mensal (1-28)
 const [diaCorte, setDiaCorte] = useState<number>(() => {
 const saved = localStorage.getItem("dyoli_dia_corte");
 return saved ? Math.min(28, Math.max(1, Number(saved))) : 1;
 });
 const [showCorteConfig, setShowCorteConfig] = useState(false);
 const [tempCorte, setTempCorte] = useState(diaCorte.toString());
 const [cicloOffset, setCicloOffset] = useState(0);
 const [showComissaoDetail, setShowComissaoDetail] = useState(false);
 const [showRetiradaModal, setShowRetiradaModal] = useState(false);
 const [retiradaValor, setRetiradaValor] = useState("");
 const [retiradaJustificativa, setRetiradaJustificativa] = useState("");
 const [salvandoRetirada, setSalvandoRetirada] = useState(false);
 const [showPaymentMethodModal, setShowPaymentMethodModal] = useState(false);

 const handleRetirarComissao = async () => {
    const valNum = parseCurrencyStr(retiradaValor);
   if (isNaN(valNum) || valNum <= 0) return toast.error("Informe um valor válido para retirada");
   
   setSalvandoRetirada(true);
   try {
     const now = new Date();
     const localDate = new Date(now.getTime() - now.getTimezoneOffset() * 60000).toISOString().split("T")[0];
     
     const payload = {
       descricao: "Retirada de Comissão",
       observacao: retiradaJustificativa.trim() || null,
       valor: valNum,
       categoria: "Pessoal/Pró-labore",
       data_vencimento: localDate,
       pago: true,
       data_pagamento: localDate,
       tipo: "comissao",
     };

     const { data: insertedData, error } = await supabase.from("despesas").insert([payload]).select();
     if (error) throw error;
     
     toast.success("Retirada registrada com sucesso!");
     setShowRetiradaModal(false);
     setRetiradaValor("");
     setRetiradaJustificativa("");
      if (insertedData) {
        setDespesas((prev) => [...prev, ...insertedData]);
        setAllTimeDespesasComissao((prev) => [...prev, ...insertedData]);
        allTimeCaixaCache = null;
      }
   } catch (err: any) {
     toast.error("Erro ao registrar retirada: " + err.message);
   } finally {
     setSalvandoRetirada(false);
   }
 };

 // Carrega/salva saldo físico manual no Supabase — deve vir ANTES de usar ciclo
 const ciclo = useMemo(() => {
 const today = new Date();
 today.setHours(12, 0, 0, 0);
 const startCurrent = new Date(today);
 if (today.getDate() >= diaCorte) {
 startCurrent.setDate(diaCorte);
 } else {
 startCurrent.setMonth(startCurrent.getMonth() - 1);
 startCurrent.setDate(diaCorte);
 }
 const start = new Date(startCurrent);
 start.setMonth(start.getMonth() + cicloOffset);
 const end = new Date(start);
 end.setMonth(end.getMonth() + 1);
 end.setDate(end.getDate() - 1);
 const toISO = (d: Date) => {
 const y = d.getFullYear();
 const m = String(d.getMonth() + 1).padStart(2, "0");
 const day = String(d.getDate()).padStart(2, "0");
 return `${y}-${m}-${day}`;
 };
 return { startISO: toISO(start), endISO: toISO(end), startDate: start, endDate: end };
 }, [diaCorte, cicloOffset]);

 // Carrega saldo físico manual do Supabase ao trocar de ciclo
 useEffect(() => {
 const key = `${ciclo.startISO}_${ciclo.endISO}`;
 (async () => {
 const { data } = await (supabase.from as any)("caixa_config").select("saldo_fisico_manual").eq("id", key).maybeSingle();
 setSaldoFisicoManual(data?.saldo_fisico_manual != null ? Number(data.saldo_fisico_manual) : null);
 })();
 }, [ciclo.startISO, ciclo.endISO]);

 const handleSaveSaldo = async () => {
 const val = parseCurrencyStr(tempSaldo);
 if (isNaN(val) || val < 0) return toast.error("Informe um valor válido");
 setSavingSaldo(true);
 try {
 const key = `${ciclo.startISO}_${ciclo.endISO}`;
 const { error } = await (supabase.from as any)("caixa_config").upsert(
   { id: key, saldo_fisico_manual: val, updated_at: new Date().toISOString() },
   { onConflict: "id" }
 );
 if (error) throw new Error(error.message || "Erro ao salvar no banco");
 setSaldoFisicoManual(val);
 setEditingSaldo(false);
 toast.success("Saldo físico atualizado!");
 } catch (e: any) {
 toast.error("Erro ao salvar: " + (e.message || "Tabela não encontrada. Crie a tabela no Supabase."));
 } finally {
 setSavingSaldo(false);
 }
 };


  const [despesas, setDespesas] = useState<{ valor: number; pago: boolean; data_vencimento: string; tipo?: string; observacao?: string; descricao?: string }[]>([]);
  const [vendas, setVendas] = useState<any[]>([]);

  const [movimentacoes, setMovimentacoes] = useState<CaixaMovimentacao[]>([]);
  const [missingAgendamentos, setMissingAgendamentos] = useState<any[]>([]);
  // FIX: contador para forçar re-fetch de movimentos quando o Realtime dispara
  const [movimentacoesRefreshTick, setMovimentacoesRefreshTick] = useState(0);

  // ── Dados ALL-TIME para comissão acumulada (sem filtro de ciclo) ──────────
  const [allTimeMovimentacoes, setAllTimeMovimentacoes] = useState<CaixaMovimentacao[]>([]);
  const [allTimeDespesasComissao, setAllTimeDespesasComissao] = useState<{ valor: number; pago: boolean }[]>([]);
  const [comissaoAjusteSaldo, setComissaoAjusteSaldo] = useState<number>(0);

  // ── Busca despesas e vendas previstas do ciclo ──────────────────────────────
  useEffect(() => {
    let cancelled = false;

    // 1. Despesas do ciclo
    (supabase.from as any)("despesas")
      .select("valor,pago,data_vencimento,tipo,observacao,descricao")
      .gte("data_vencimento", ciclo.startISO)
      .lte("data_vencimento", ciclo.endISO)
      .limit(1000)
      .then(({ data }: any) => {
        if (!cancelled && data) setDespesas(data);
      });

    // 2. Vendas agendadas/realizadas no ciclo (usadas apenas no previsto)
    (supabase.from as any)("vendas")
      .select("id,cliente_id,cliente_nome,valor_total,forma_pagamento,pago,data_venda,created_at")
      .gte("data_venda", ciclo.startISO)
      .lte("data_venda", ciclo.endISO)
      .limit(1000)
      .then(({ data }: any) => {
        if (!cancelled && data) setVendas(data);
      });

    return () => { cancelled = true; };
  }, [ciclo.startISO, ciclo.endISO]);

  // Busca ALL-TIME para comissão acumulada — cache curto em memória + queries paralelas
  useEffect(() => {
    let cancelled = false;
    if (allTimeCaixaCache && Date.now() - allTimeCaixaCache.fetchedAt < ALL_TIME_CACHE_TTL_MS) {
      setAllTimeMovimentacoes(allTimeCaixaCache.movs);
      setAllTimeDespesasComissao(allTimeCaixaCache.desp);
      if (allTimeCaixaCache.ajuste != null) setComissaoAjusteSaldo(allTimeCaixaCache.ajuste);
      return;
    }

    (async () => {
      const [movsAntigosRes, movsNovosRes, despRes, configRes] = await Promise.all([
        // Antes do corte: mesma consulta de sempre, para não alterar o acumulado já exibido.
        (supabase.from as any)("caixa_movimentacoes")
          .select("valor,tipo,contabiliza_comissao,forma_pagamento,referencia_tipo,referencia_id,data_pagamento,ocorrido_em,origem,cliente_nome,inferido")
          .lt("ocorrido_em", CORTE_CORRECAO_ISO)
          .order("ocorrido_em", { ascending: false })
          .limit(20000),
        // Do corte em diante: todas as páginas, sem perder movimentações.
        fetchAllRows<any>((from, to) => (supabase.from as any)("caixa_movimentacoes")
          .select("valor,tipo,contabiliza_comissao,forma_pagamento,referencia_tipo,referencia_id,data_pagamento,ocorrido_em,origem,cliente_nome,inferido")
          .gte("ocorrido_em", CORTE_CORRECAO_ISO)
          .order("ocorrido_em", { ascending: false })
          .order("id")
          .range(from, to)),
        (supabase.from as any)("despesas")
          .select("valor,pago")
          .eq("tipo", "comissao")
          .eq("pago", true)
          .limit(5000),
        (supabase.from as any)("caixa_config")
          .select("saldo_fisico_manual")
          .eq("id", "comissao_ajuste_saldo")
          .maybeSingle(),
      ]);

      if (cancelled) return;
      const movsError = movsAntigosRes.error || movsNovosRes.error;
      const movsRes = {
        error: movsError,
        data: movsError ? null : [...(movsNovosRes.data || []), ...(movsAntigosRes.data || [])],
      };
      const normalizedMovs = (movsRes.data || []).map((m: any) => ({ ...m, valor: Number(m.valor) }));
      const despData = despRes.data || [];
      const ajusteVal = configRes.data?.saldo_fisico_manual != null
        ? Number(configRes.data.saldo_fisico_manual)
        : null;

      if (movsRes.data) setAllTimeMovimentacoes(normalizedMovs);
      if (despRes.data) setAllTimeDespesasComissao(despData);
      if (ajusteVal != null) setComissaoAjusteSaldo(ajusteVal);

      if (!movsRes.error && !despRes.error) {
        allTimeCaixaCache = {
          fetchedAt: Date.now(),
          movs: normalizedMovs,
          desp: despData,
          ajuste: ajusteVal,
        };
      }
    })();
    return () => { cancelled = true; };
  }, []);

  // Livro-caixa canônico. Inclui também o dia selecionado quando o usuário
  // navega para fora do ciclo exibido no fechamento diário.
  useEffect(() => {
    let cancelled = false;
    const rangeStart = caixaDate < ciclo.startISO ? caixaDate : ciclo.startISO;
    const rangeEnd = caixaDate > ciclo.endISO ? caixaDate : ciclo.endISO;

    const loadMovimentos = async () => {
      const { data, error } = await fetchAllRows<any>((from, to) => (supabase.from as any)("caixa_movimentacoes")
        .select("*")
        .gte("data_pagamento", rangeStart)
        .lte("data_pagamento", rangeEnd)
        .order("ocorrido_em", { ascending: false })
        .order("id")
        .range(from, to));

      if (cancelled) return;
      if (error) {
        console.error("Erro ao carregar movimentos do caixa:", error);
        setMovimentacoes([]);
        return;
      }
      setMovimentacoes((data || []).map((m: any) => ({ ...m, valor: Number(m.valor) })));
    };

    loadMovimentos();

    // FIX: O canal usa nome FIXO ('caixa-movimentos-realtime') para não recriar
    // conexão a cada mudança de data — mas como as dependências do useEffect incluem
    // as datas, o canal ainda era recriado. Separamos: o Realtime fica num useEffect
    // próprio sem dependências de data (ver abaixo), e aqui só fazemos cleanup do cancelled.
    return () => {
      cancelled = true;
    };
  }, [ciclo.startISO, ciclo.endISO, caixaDate, movimentacoesRefreshTick]);

  // FIX: Canal Realtime em useEffect separado, SEM dependências de data.
  // Assim é criado UMA VEZ e não recriado ao navegar entre períodos.
  useEffect(() => {
    const channel = supabase
      .channel('caixa-movimentos-realtime')
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "caixa_movimentacoes" },
        () => {
          allTimeCaixaCache = null;
          // Incrementa o tick para re-disparar o useEffect de dados sem recriar o canal
          setMovimentacoesRefreshTick(t => t + 1);
        },
      )
      .subscribe();
    return () => {
      supabase.removeChannel(channel);
    };
  }, []); // ← sem dependências: cria UMA VEZ, nunca recria

  // ── Busca agendamentos faltantes ligados a movimentos do ciclo ──────────────
  // Roda em separado para não bloquear o fetch dos movimentos
  useEffect(() => {
    if (movimentacoes.length === 0) { setMissingAgendamentos([]); return; }

    const movimentoIds = new Set(
      movimentacoes
        .filter((m) => m.referencia_tipo === "agendamento")
        .map((m) => m.referencia_id),
    );
    const existingIds = new Set(agendamentos.map(a => a.id));
    const missingIds = [...movimentoIds].filter(id => !existingIds.has(id));

    if (missingIds.length === 0) { setMissingAgendamentos([]); return; }

    // Limite conservador: agendamentos muito antigos não precisam ser trazidos todos
    supabase.from("agendamentos").select("*").in("id", missingIds.slice(0, 200))
      .then(({ data }) => { if (data) setMissingAgendamentos(data); });
  }, [movimentacoes, agendamentos]);

  const allAgendamentos = useMemo(() => {
    const vList = vendas.map(v => ({
      id: v.id,
      servico: "Venda de Produtos",
      variacao: "Loja",
      // Usa data_venda se disponível; caso contrário, converte created_at para data LOCAL (evita bug UTC vs UTC-3)
      data_agendamento: v.data_venda || (v.created_at ? new Date(new Date(v.created_at).getTime() - new Date().getTimezoneOffset() * 60000).toISOString().split("T")[0] : undefined),
      horario: v.created_at ? `${String(new Date(v.created_at).getHours()).padStart(2, "0")}:${String(new Date(v.created_at).getMinutes()).padStart(2, "0")}` : "00:00",
      valor: Number(v.valor_total),
      valor_pago: v.pago ? Number(v.valor_total) : 0,
      valor_troco: 0,
      valor_gorjeta: 0,
      valor_credito: 0,
      status: v.pago ? "concluido" : "pendente",
      forma_pagamento: v.forma_pagamento,
      created_at: v.created_at,
      user_id: v.cliente_id || "admin",
      cliente_nome: v.cliente_nome,
    }));
    return [...agendamentos, ...missingAgendamentos, ...vList];
  }, [agendamentos, missingAgendamentos, vendas]);

  const faturasFinanceiras = useMemo(() => {
    const byId = new Map(allAgendamentos.map((a) => [a.id, a]));
    return movimentacoes
    .filter((movimento) =>
      movimento.data_pagamento >= ciclo.startISO && movimento.data_pagamento <= ciclo.endISO,
    )
    .map((movimento) => {
      const linked = byId.get(movimento.referencia_id);
      const dataAgendamento = linked?.data_agendamento || movimento.data_pagamento;
      return {
        ...(linked || {}),
        id: linked?.id || movimento.referencia_id,
        _movimentoId: movimento.id,
        _referenciaId: movimento.referencia_id,
        _referenciaTipo: movimento.referencia_tipo,
        valor: Number(linked?.valor || Math.abs(movimento.valor)),
        valor_pago: Number(movimento.valor),
        data_agendamento: dataAgendamento,
        data_fatura: movimento.data_pagamento,
        horario: linked?.horario || new Date(movimento.ocorrido_em).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" }),
        forma_pagamento: movimento.forma_pagamento || linked?.forma_pagamento,
        cliente_nome: movimento.cliente_nome || linked?.cliente_nome,
        servico: movimento.tipo === "gorjeta" ? "Gorjeta" : (movimento.descricao || linked?.servico || "Pagamento"),
        status: linked?.status || "concluido",
        user_id: linked?.user_id || "admin",
        observacao: movimento.contabiliza_comissao ? linked?.observacao : "SEM_COMISSAO",
        is_extra: movimento.tipo === "gorjeta",
        tipo_movimento: movimento.tipo,
        inferido: movimento.inferido,
      };
    });
  }, [allAgendamentos, movimentacoes, ciclo.startISO, ciclo.endISO]);

 // Fechamento do dia
 const caixaData = useMemo(() => {
   return calculateDailyClosing(allAgendamentos, movimentacoes, caixaDate);
 }, [allAgendamentos, movimentacoes, caixaDate]);

 const comissaoDia = useMemo(
   () => calculateCommission(caixaData.pagamentos, comissaoPct, comissaoHistory),
   [caixaData.pagamentos, comissaoPct, comissaoHistory],
 );

 // Lista de pagamentos por período
 const periodRange = useMemo(() => {
 const now = new Date();
 const todayISO = new Date(now.getTime() - now.getTimezoneOffset() * 60000).toISOString().split("T")[0];
 if (period === "hoje") return { start: todayISO, end: todayISO };
 if (period === "semana") {
 const wa = new Date(now); wa.setDate(wa.getDate() - 7);
 const wh = new Date(now); wh.setDate(wh.getDate() + 7);
 return { start: new Date(wa.getTime() - wa.getTimezoneOffset() * 60000).toISOString().split("T")[0], end: new Date(wh.getTime() - wh.getTimezoneOffset() * 60000).toISOString().split("T")[0] };
 }
 if (period === "mes") return { start: ciclo.startISO, end: ciclo.endISO };
 if (period === "personalizado" && customStart && customEnd) return { start: customStart, end: customEnd };
 return { start: "0000-01-01", end: "9999-12-31" };
 }, [period, ciclo, customStart, customEnd]);

 const filtered = useMemo(() => {
 return faturasFinanceiras.filter((f) =>
   f.data_fatura >= periodRange.start && f.data_fatura <= periodRange.end,
 );
 }, [faturasFinanceiras, periodRange]);

 // Cálculos do ciclo (compartilhados)
 const cicloStats = useMemo(() => {
 const cicloAgs = allAgendamentos.filter(
 (a) => a.status !== "cancelado" && a.status !== "falta" &&
 a.data_agendamento >= ciclo.startISO && a.data_agendamento <= ciclo.endISO,
 );  
 const recebido = faturasFinanceiras.reduce((s, f) => s + Number(f.valor_pago || 0), 0);
 const total = cicloAgs.reduce((s, a) => s + Math.max(0, Number(a.valor) - Number(a.valor_desconto_credito || 0)) + Number(a.valor_gorjeta || 0), 0);
 const pagoComCredito = cicloAgs.reduce((s, a) => s + Number(a.valor_desconto_credito || 0), 0);
 const gorjetas = faturasFinanceiras.filter(f => f.servico === "Gorjeta").reduce((s, f) => s + Number(f.valor_pago || 0), 0);
 const trocos = faturasFinanceiras.filter(f => f.servico === "Troco").reduce((s, f) => s + Number(f.valor_pago || 0), 0);
 
 const desp = despesas
 .filter((d) => (d.tipo || "estudio") === "estudio" && d.pago && d.data_vencimento >= ciclo.startISO && d.data_vencimento <= ciclo.endISO)
 .reduce((s, d) => s + Number(d.valor), 0);
 const despPessoal = despesas
 .filter((d) => d.tipo === "comissao" && d.pago && d.data_vencimento >= ciclo.startISO && d.data_vencimento <= ciclo.endISO)
 .reduce((s, d) => s + Number(d.valor), 0);

 const baseComissao = faturasFinanceiras.reduce((s, f) => {
    if (f.observacao === "SEM_COMISSAO" || f.servico === "Gorjeta") return s;
    return s + Number(f.valor_pago || 0);
  }, 0);
  const comissaoGerada = faturasFinanceiras.reduce((acc, f) => {
    if (f.observacao === "SEM_COMISSAO") return acc;
    if (f.servico === "Gorjeta") return acc + Number(f.valor_pago || 0);
    const rate = getCommissionRateForDate(f.data_fatura, comissaoHistory, comissaoPct);
    return acc + Number(f.valor_pago || 0) * (rate / 100);
  }, 0);
  
  const lucro = recebido - desp - comissaoGerada;
  const comissao = comissaoGerada - despPessoal;
  const saldoEmCaixa = recebido - desp - despPessoal;
  
  const today = new Date(); today.setHours(12, 0, 0, 0);
  const totalDays = Math.round((ciclo.endDate.getTime() - ciclo.startDate.getTime()) / 86400000) + 1;
  const elapsedDays = Math.max(0, Math.min(totalDays, Math.round((today.getTime() - ciclo.startDate.getTime()) / 86400000) + 1));
  const progress = cicloOffset === 0 ? Math.round((elapsedDays / totalDays) * 100) : (cicloOffset < 0 ? 100 : 0);
  const qtd = cicloAgs.filter((a) => a.servico !== "Adição de Crédito").length;
  return { recebido, total, pagoComCredito, gorjetas, trocos, desp, despPessoal, lucro, comissao, comissaoGerada, baseComissao, totalDays, elapsedDays, progress, qtd, items: cicloAgs, saldoEmCaixa };
 }, [allAgendamentos, ciclo, despesas, comissaoPct, comissaoHistory, cicloOffset]);

 // ── Comissão ACUMULADA (all-time, nunca zera) ─────────────────────────────
 const comissaoAcumulada = useMemo(() => {
   const gorjetasTotal = allTimeMovimentacoes
     .filter((m) => m.tipo === "gorjeta")
     .reduce((s, m) => s + Number(m.valor), 0);
   const retiradaTotal = allTimeDespesasComissao
     .reduce((s, d) => s + Number(d.valor), 0);
   const gerada = allTimeMovimentacoes
     .filter((m) => m.tipo !== "gorjeta" && m.contabiliza_comissao)
     .reduce((acc, m) => {
       const rate = getCommissionRateForDate(m.data_pagamento, comissaoHistory, comissaoPct);
       return acc + Number(m.valor) * (rate / 100);
     }, 0) + gorjetasTotal + comissaoAjusteSaldo;
   return { gerada, retirada: retiradaTotal, disponivel: gerada - retiradaTotal };
 }, [allTimeMovimentacoes, allTimeDespesasComissao, comissaoPct, comissaoHistory, comissaoAjusteSaldo]);

 // ── Breakdown por forma de pagamento (ciclo) ──
 const paymentMethodStats = useMemo(() => {
  const totals: Record<string, number> = { pix: 0, cartao: 0, dinheiro: 0, outro: 0 };
  const counts: Record<string, number> = { pix: 0, cartao: 0, dinheiro: 0, outro: 0 };
  const items: Record<string, Agendamento[]> = { pix: [], cartao: [], dinheiro: [], outro: [] };
   faturasFinanceiras.forEach((a) => {
    const pago = Number(a.valor_pago || 0);
    if (pago === 0) return;
    
    if (a.forma_pagamento && a.forma_pagamento.includes("|")) {
      const parts = a.forma_pagamento.split("|");
      const parsed = parts.map((part) => {
        const [method, valStr] = part.split(":");
        return { method, value: Number(valStr || 0) };
      }).filter((part) => part.value > 0);
      const partTotal = parsed.reduce((sum, part) => sum + part.value, 0);
      const exactPart = parsed.find((part) => Math.abs(part.value - Math.abs(pago)) < 0.01);

      if (Math.abs(partTotal - Math.abs(pago)) < 0.01) {
        parsed.forEach(({ method, value }) => {
          const key = normalizePaymentMethod(method);
          const signedValue = pago < 0 ? -value : value;
          totals[key] += signedValue;
          if (pago > 0) counts[key] += 1;
          items[key].push({ ...a, valor_pago: signedValue });
        });
        return;
      }
      if (exactPart) {
        const key = normalizePaymentMethod(exactPart.method);
        totals[key] += pago;
        if (pago > 0) counts[key] += 1;
        items[key].push(a);
        return;
      }
    }

    const key = normalizePaymentMethod(a.forma_pagamento);
    totals[key] += pago;
    if (pago > 0) counts[key] += 1;
    items[key].push(a);
   });
  const grandTotal = totals.pix + totals.cartao + totals.dinheiro + totals.outro;
  return { totals, counts, items, grandTotal };
 }, [faturasFinanceiras]);

 const comissaoBreakdown = useMemo(() => {
 const byDay: Record<string, { date: string; recebido: number; qtd: number }> = {};
 faturasFinanceiras.forEach((f) => {
  const pago = Number(f.valor_pago || 0);
  if (pago <= 0) return;
  const dateStr = f.data_fatura;
 if (!byDay[dateStr]) {
 byDay[dateStr] = { date: dateStr, recebido: 0, qtd: 0 };
 }
 byDay[dateStr].recebido += pago;
 if (!f.is_extra && f.servico !== "Troco" && f.servico !== "Gorjeta") {
   byDay[dateStr].qtd += 1;
 }
 });
 return Object.values(byDay).sort((a, b) => b.date.localeCompare(a.date));
 }, [faturasFinanceiras]);

 const fmtShort = (d: Date) => d.toLocaleDateString("pt-BR", { day: "2-digit", month: "short" });

 return (
 <div className="space-y-5">
 {/* ═══════════ HERO: CICLO ATUAL ═══════════ */}
 <div className="relative overflow-hidden rounded-3xl border border-gold/25 bg-gradient-to-br from-gold/[0.10] via-purple-500/[0.05] to-transparent">
 {/* Glows ambientes */}
 <div className="pointer-events-none absolute -top-24 -right-20 w-72 h-72 rounded-full bg-gold/15 blur-3xl animate-[hero-glow_6s_ease-in-out_infinite]" />
 <div className="pointer-events-none absolute -bottom-28 -left-20 w-64 h-64 rounded-full bg-purple-500/15 blur-3xl animate-[hero-glow-alt_7s_ease-in-out_infinite]" />
 <div className="pointer-events-none absolute top-8 right-16 w-1 h-1 rounded-full bg-gold/60 animate-[float-particle_4s_ease-in-out_infinite]" />
 <div className="pointer-events-none absolute top-20 right-32 w-0.5 h-0.5 rounded-full bg-purple-300/60 animate-[float-particle-delayed_5s_ease-in-out_infinite]" />

 <div className="relative p-5 space-y-4">
 {/* Header com navegação */}
 <div className="flex items-center justify-between">
 <div className="flex items-center gap-2">
 <span className="w-9 h-9 rounded-2xl bg-gold/15 border border-gold/25 flex items-center justify-center shadow-[0_0_16px_-4px_hsl(40_60%_60%/0.4)]">
 <Wallet className="w-4 h-4 text-gold" />
 </span>
 <div>
 <p className="font-body text-[9px] text-gold/70 uppercase tracking-[0.25em] font-semibold flex items-center gap-1">
 <Sparkles className="w-2.5 h-2.5 animate-pulse" />
 {cicloOffset === 0 ? "Ciclo atual" : cicloOffset < 0 ? `${Math.abs(cicloOffset)} ciclo(s) atrás` : `+${cicloOffset} ciclo(s)`}
 </p>
 <p className="font-heading text-[15px] font-bold text-primary-foreground tabular-nums tracking-tight">
 {fmtShort(ciclo.startDate)} → {fmtShort(ciclo.endDate)}
 </p>
 </div>
 </div>
 <div className="flex items-center gap-1">
  <button onClick={() => setModalConfig({open: true, tab: "entrada"})} className="hidden sm:flex px-3 py-1.5 rounded-xl bg-green-500/15 border border-green-500/30 hover:bg-green-500/25 text-green-400 font-body text-[10px] font-bold uppercase tracking-wider transition-all items-center gap-1.5" aria-label="Registrar Pagamento">
    <Plus className="w-3.5 h-3.5" /> Pagamento
  </button>
  <button onClick={() => setModalConfig({open: true, tab: "saida"})} className="hidden sm:flex px-3 py-1.5 rounded-xl bg-red-500/15 border border-red-500/30 hover:bg-red-500/25 text-red-400 font-body text-[10px] font-bold uppercase tracking-wider transition-all items-center gap-1.5" aria-label="Registrar Gasto">
    <Plus className="w-3.5 h-3.5" /> Gasto
  </button>
  <button onClick={() => setModalConfig({open: true, tab: "entrada"})} className="sm:hidden w-8 h-8 rounded-xl bg-green-500/15 border border-green-500/30 hover:bg-green-500/25 flex items-center justify-center text-green-400 transition-all" aria-label="Nova Entrada">
    <Plus className="w-4 h-4" />
  </button>
  <button onClick={() => setModalConfig({open: true, tab: "saida"})} className="sm:hidden w-8 h-8 rounded-xl bg-red-500/15 border border-red-500/30 hover:bg-red-500/25 flex items-center justify-center text-red-400 transition-all" aria-label="Nova Saída">
    <Plus className="w-4 h-4" />
  </button>
 <button onClick={() => setCicloOffset((o) => o - 1)} className="w-8 h-8 rounded-xl bg-primary-foreground/[0.04] border border-primary-foreground/[0.06] hover:bg-gold/10 hover:border-gold/20 hover:text-gold flex items-center justify-center text-primary-foreground/85 transition-all" aria-label="Ciclo anterior">
 <ChevronLeft className="w-4 h-4" />
 </button>
 <button onClick={() => setCicloOffset((o) => o + 1)} className="w-8 h-8 rounded-xl bg-primary-foreground/[0.04] border border-primary-foreground/[0.06] hover:bg-gold/10 hover:border-gold/20 hover:text-gold flex items-center justify-center text-primary-foreground/85 transition-all" aria-label="Próximo ciclo">
 <ChevronRight className="w-4 h-4" />
 </button>
 {cicloOffset !== 0 && (
 <button onClick={() => setCicloOffset(0)} className="px-2.5 py-1.5 rounded-xl bg-gold/15 text-gold font-body text-[10px] font-bold uppercase tracking-wider hover:bg-gold/25 transition-all border border-gold/20">
 Hoje
 </button>
 )}
 <button onClick={() => { setShowCorteConfig(!showCorteConfig); setTempCorte(diaCorte.toString()); }} className="w-8 h-8 rounded-xl bg-primary-foreground/[0.04] border border-primary-foreground/[0.06] hover:bg-gold/10 hover:border-gold/20 hover:text-gold flex items-center justify-center text-primary-foreground/75 transition-all" aria-label="Configurar dia de corte">
 <Settings className="w-3.5 h-3.5" />
 </button>
 </div>
 </div>

 {/* Número-herói: TOTAL RECEBIDO */}
 <div className="text-center py-2">
 <p className="font-body text-[10px] text-primary-foreground/75 uppercase tracking-[0.3em] mb-1 flex items-center justify-center gap-1.5">
 <span className="w-1.5 h-1.5 rounded-full bg-green-400 animate-pulse" />
 Total Recebido
 </p>
 <p className="font-heading text-4xl sm:text-5xl font-bold tabular-nums tracking-tight text-green-400 drop-shadow-[0_0_18px_hsl(142_70%_55%/0.45)]">
 {formatCurrency(cicloStats.recebido)}
 </p>
 <button
 type="button"
 onClick={() => setShowComissaoDetail(true)}
 className="inline-flex items-center gap-2 mt-2 px-3 py-1.5 rounded-full bg-purple-500/10 border border-purple-500/20 hover:bg-purple-500/20 hover:border-purple-400/40 hover:scale-[1.02] active:scale-[0.98] transition-all cursor-pointer group"
 aria-label="Ver detalhes da comissão acumulada"
 >
 <Sparkles className="w-3 h-3 text-purple-300 group-hover:animate-pulse" />
 <span className="font-body text-[10px] text-purple-300/80 uppercase tracking-wider font-medium">
 Comissão acumulada
 </span>
 <span className="font-heading text-[12px] font-bold text-purple-200 tabular-nums">
 {formatCurrency(comissaoAcumulada.disponivel)}
 </span>
 <Info className="w-3 h-3 text-purple-300/60 group-hover:text-purple-200 transition-colors" />
 </button>
 </div>

 {/* Barra de progresso */}
 <div>
 <div className="flex items-center justify-between mb-1.5 px-0.5">
 <span className="font-body text-[10px] text-primary-foreground/75 uppercase tracking-[0.2em] flex items-center gap-1 font-medium">
 <Clock className="w-3 h-3 text-gold/60" />
 {cicloOffset === 0 ? `Dia ${cicloStats.elapsedDays}` : "Fechado"}
 <span className="text-primary-foreground/85">/ {cicloStats.totalDays}</span>
 </span>
 <span className="font-heading text-[11px] font-bold text-gold tabular-nums tracking-tight">
 {cicloStats.progress}%
 </span>
 </div>
 <div className="relative h-2.5 rounded-full bg-primary-foreground/[0.06] overflow-hidden border border-primary-foreground/[0.04]">
 <div
 className="absolute inset-y-0 left-0 rounded-full bg-gradient-to-r from-gold via-gold/90 to-purple-400 transition-all duration-1000 ease-out shadow-[0_0_14px_hsl(40_60%_60%/0.6)]"
 style={{ width: `${cicloStats.progress}%` }}
 >
 <div className="absolute inset-0 rounded-full bg-gradient-to-r from-transparent via-white/30 to-transparent" style={{ animation: "shimmer 2.5s ease-in-out infinite" }} />
 </div>
 {cicloOffset === 0 && cicloStats.progress > 2 && cicloStats.progress < 98 && (
 <div
 className="absolute top-1/2 -translate-y-1/2 w-3.5 h-3.5 rounded-full bg-gold border-2 border-background shadow-[0_0_12px_hsl(40_70%_60%/0.9)] animate-pulse"
 style={{ left: `calc(${cicloStats.progress}% - 7px)` }}
 />
 )}
 </div>
 <div className="flex items-center justify-between mt-1.5 px-0.5">
 <span className="font-body text-[9px] text-primary-foreground/75 tabular-nums">
 {fmtShort(ciclo.startDate)}
 </span>
 {cicloOffset === 0 ? (
 <span className="font-body text-[9px] text-purple-300/80 tabular-nums flex items-center gap-1 font-medium">
 <span className="w-1 h-1 rounded-full bg-purple-400 animate-pulse" />
 {Math.max(0, cicloStats.totalDays - cicloStats.elapsedDays)} {cicloStats.totalDays - cicloStats.elapsedDays === 1 ? "dia restante" : "dias restantes"}
 </span>
 ) : (
 <span className="font-body text-[9px] text-primary-foreground/75">
 corte dia {diaCorte}
 </span>
 )}
 <span className="font-body text-[9px] text-primary-foreground/75 tabular-nums">
 {fmtShort(ciclo.endDate)}
 </span>
 </div>
 </div>

 {/* Cards de métricas */}
 <div className="grid grid-cols-3 gap-2">
 {/* Card Saldo Físico — editável manualmente */}
 <div className={`p-3 rounded-2xl border transition-all ${
 saldoFisicoManual !== null
 ? (saldoFisicoManual >= 0 ? "bg-green-500/[0.06] border-green-500/25" : "bg-red-500/[0.05] border-red-500/25")
 : (cicloStats.saldoEmCaixa >= 0 ? "bg-green-500/[0.06] border-green-500/15" : "bg-red-500/[0.05] border-red-500/15")
 }`}>
 <div className="flex items-center justify-between">
 <p className="font-body text-[9px] text-primary-foreground/75 uppercase tracking-widest font-medium" title="Clique no lápis para definir o valor real em caixa">Saldo Físico</p>
 <button
 type="button"
 onClick={() => { setTempSaldo(saldoFisicoManual !== null ? String(saldoFisicoManual).replace(".",",") : String(cicloStats.saldoEmCaixa.toFixed(2)).replace(".",",")); setEditingSaldo(true); }}
 className="w-4 h-4 flex items-center justify-center text-primary-foreground/40 hover:text-gold transition-colors"
 aria-label="Editar saldo físico"
 >
 <Pencil className="w-2.5 h-2.5" />
 </button>
 </div>
 {editingSaldo ? (
 <div className="mt-1 flex items-center gap-1">
 <input
 type="text"
 inputMode="decimal"
 value={tempSaldo}
 onChange={(e) => setTempSaldo(e.target.value)}
 onKeyDown={(e) => { if (e.key === "Enter") handleSaveSaldo(); if (e.key === "Escape") setEditingSaldo(false); }}
 autoFocus
 className="w-full bg-primary-foreground/[0.08] border border-gold/30 rounded-lg px-1.5 py-1 font-heading text-[13px] font-bold text-gold tabular-nums focus:outline-none focus:border-gold/60"
 />
 <button type="button" onClick={handleSaveSaldo} disabled={savingSaldo} className="w-5 h-5 rounded bg-green-500/20 hover:bg-green-500/40 flex items-center justify-center shrink-0" aria-label="Salvar">
 <Check className="w-3 h-3 text-green-300" />
 </button>
 <button type="button" onClick={() => setEditingSaldo(false)} className="w-5 h-5 rounded bg-red-500/20 hover:bg-red-500/40 flex items-center justify-center shrink-0" aria-label="Cancelar">
 <X className="w-3 h-3 text-red-300" />
 </button>
 </div>
 ) : (
 <>
 <p className={`font-heading text-[15px] font-bold ${
 (saldoFisicoManual ?? cicloStats.saldoEmCaixa) >= 0 ? "text-green-400" : "text-red-400"
 } tabular-nums mt-1 leading-tight`}>
 {formatCurrency(saldoFisicoManual ?? cicloStats.saldoEmCaixa)}
 </p>
 <p className="font-body text-[9px] text-primary-foreground/95 mt-0.5">
 {saldoFisicoManual !== null ? "valor real contado ✏️" : "dinheiro em caixa"}
 </p>
 </>
 )}
 </div>

 <div className="p-3 rounded-2xl bg-gold/[0.06] border border-gold/15 hover:border-gold/25 transition-all">
 <p className="font-body text-[9px] text-primary-foreground/75 uppercase tracking-widest font-medium">Previsto</p>
 <p className="font-heading text-[15px] font-bold text-gold tabular-nums mt-1 leading-tight">{formatCurrency(cicloStats.total)}</p>
 <p className="font-body text-[9px] text-primary-foreground/95 mt-0.5">total bruto</p>
 </div>

 {/* Lucro do Ciclo — ajustado pela diferença do saldo físico manual */}
 {(() => {
 const diferencaSaldo = saldoFisicoManual !== null ? (saldoFisicoManual - cicloStats.saldoEmCaixa) : 0;
 const lucroAjustado = cicloStats.lucro + diferencaSaldo;
 const temAjuste = saldoFisicoManual !== null && Math.abs(diferencaSaldo) > 0.01;
 return (
 <div className={`p-3 rounded-2xl border transition-all ${
 lucroAjustado >= 0 ? "bg-green-500/[0.06] border-green-500/15 hover:border-green-500/25" : "bg-red-500/[0.05] border-red-500/15 hover:border-red-500/25"
 }`}>
 <p className="font-body text-[9px] text-primary-foreground/75 uppercase tracking-widest font-medium">Lucro do Ciclo</p>
 <p className={`font-heading text-[15px] font-bold ${
 lucroAjustado >= 0 ? "text-green-400" : "text-red-400"
 } tabular-nums mt-1 leading-tight`}>{formatCurrency(lucroAjustado)}</p>
 <p className="font-body text-[9px] text-primary-foreground/95 mt-0.5">
 {temAjuste ? (
 <span title={`Ajuste: ${diferencaSaldo >= 0 ? "+" : ""}${formatCurrency(diferencaSaldo)}`}>
 {diferencaSaldo >= 0 ? "+" : ""}{formatCurrency(diferencaSaldo)} ajuste
 </span>
 ) : "resultado real"}
 </p>
 </div>
 );
 })()}
 </div>

 {/* Config dia de corte */}
 {showCorteConfig && (
 <div className="pt-3 border-t border-primary-foreground/[0.08] space-y-2 animate-fade-in">
 <label className="font-body text-[10px] text-primary-foreground/85 uppercase tracking-wider">Dia que fecha o mês (1 a 28)</label>
 <div className="flex gap-2">
 <input type="number" min="1" max="28" value={tempCorte} onChange={(e) => setTempCorte(e.target.value)} className="flex-1 px-3 py-2 rounded-xl bg-primary-foreground/[0.05] border border-gold/20 text-primary-foreground font-body text-[13px] focus:outline-none focus:ring-2 focus:ring-gold/30 tabular-nums" />
 <button onClick={() => {
 const val = Math.min(28, Math.max(1, Number(tempCorte) || 1));
 setDiaCorte(val);
 localStorage.setItem("dyoli_dia_corte", val.toString());
 setCicloOffset(0);
 setShowCorteConfig(false);
 }} className="px-4 py-2 rounded-xl bg-gold/10 text-gold font-body text-[12px] font-medium hover:bg-gold/20 transition-all">
 Salvar
 </button>
 </div>
 <div className="flex gap-1.5 flex-wrap">
 {[1, 5, 10, 15, 20, 25].map((d) => (
 <button key={d} onClick={() => setTempCorte(d.toString())} className={`px-2.5 py-1 rounded-full font-body text-[10px] border transition-all tabular-nums ${Number(tempCorte) === d ? "bg-gold/15 text-gold border-gold/30" : "bg-primary-foreground/[0.03] text-primary-foreground/75 border-primary-foreground/[0.06] hover:border-gold/20"}`}>
 dia {d}
 </button>
 ))}
 </div>
 <p className="font-body text-[10px] text-primary-foreground/95 leading-relaxed">
 O ciclo do "Mês" começa neste dia e termina um dia antes do próximo corte. Ao virar, as finanças do período zeram automaticamente e um novo ciclo começa.
 </p>
 </div>
 )}
 </div>
 </div>

 {/* ═══════════ GRÁFICO: FORMAS DE PAGAMENTO DO CICLO ═══════════ */}
 <button
  type="button"
  onClick={() => setShowPaymentMethodModal(true)}
  className="w-full text-left relative overflow-hidden rounded-3xl border border-primary-foreground/[0.08] bg-gradient-to-br from-primary-foreground/[0.04] to-transparent hover:border-gold/20 transition-all group"
  aria-label="Ver detalhes das formas de pagamento"
 >
  <div className="relative p-5">
   {/* Header */}
   <div className="flex items-center justify-between mb-4">
    <div className="flex items-center gap-2">
     <span className="w-8 h-8 rounded-xl bg-gold/10 border border-gold/20 flex items-center justify-center">
      <DollarSign className="w-3.5 h-3.5 text-gold" />
     </span>
     <div>
      <p className="font-body text-[9px] text-primary-foreground/75 uppercase tracking-[0.2em] font-semibold">Formas de Pagamento</p>
      <p className="font-heading text-[13px] font-bold text-primary-foreground">{formatCurrency(paymentMethodStats.grandTotal)}</p>
     </div>
    </div>
    <span className="font-body text-[9px] text-gold/70 uppercase tracking-wider flex items-center gap-1 group-hover:text-gold transition-colors">
     detalhes <ChevronRight className="w-3 h-3" />
    </span>
   </div>

   {/* Barras horizontais */}
   <div className="space-y-2.5">
    {([
     { key: "pix", label: "PIX", icon: <img src={pixIcon} alt="PIX" className="w-3.5 h-3.5 opacity-90" />, color: "bg-emerald-400", glow: "shadow-[0_0_8px_hsl(160_70%_55%/0.6)]", textColor: "text-emerald-400" },
     { key: "cartao", label: "Cartão", icon: <CreditCard className="w-3.5 h-3.5 text-blue-400" />, color: "bg-blue-400", glow: "shadow-[0_0_8px_hsl(215_80%_65%/0.6)]", textColor: "text-blue-400" },
     { key: "dinheiro", label: "Dinheiro", icon: <Banknote className="w-3.5 h-3.5 text-gold" />, color: "bg-gold", glow: "shadow-[0_0_8px_hsl(40_60%_60%/0.6)]", textColor: "text-gold" },
    ] as const).map(({ key, label, icon, color, glow, textColor }) => {
     const val = paymentMethodStats.totals[key];
     const pct = paymentMethodStats.grandTotal > 0 ? Math.round((val / paymentMethodStats.grandTotal) * 100) : 0;
     const cnt = paymentMethodStats.counts[key];
     return (
      <div key={key}>
       <div className="flex items-center justify-between mb-1">
        <span className="font-body text-[10px] text-primary-foreground/85 flex items-center gap-1.5">
         <span className="flex items-center justify-center w-4 h-4">{icon}</span> {label}
         <span className="text-primary-foreground/40 text-[9px]">({cnt} {cnt === 1 ? "pag." : "pag."})</span>
        </span>
        <span className={`font-heading text-[11px] font-bold tabular-nums ${textColor}`}>{formatCurrency(val)}</span>
       </div>
       <div className="h-1.5 rounded-full bg-primary-foreground/[0.06] overflow-hidden">
        <div
         className={`h-full rounded-full ${color} ${glow} transition-all duration-700 ease-out`}
         style={{ width: `${pct}%` }}
        />
       </div>
      </div>
     );
    })}
   </div>

   {/* Mini total por tipo */}
   {paymentMethodStats.grandTotal > 0 && (
    <div className="mt-3 pt-3 border-t border-primary-foreground/[0.06] grid grid-cols-3 gap-2 text-center">
     {([
      { key: "pix", label: "PIX", textColor: "text-emerald-400" },
      { key: "cartao", label: "Cartão", textColor: "text-blue-400" },
      { key: "dinheiro", label: "Dinheiro", textColor: "text-gold" },
     ] as const).map(({ key, label, textColor }) => (
      <div key={key}>
       <p className={`font-heading text-[11px] font-bold tabular-nums ${textColor}`}>
        {paymentMethodStats.grandTotal > 0 ? Math.round((paymentMethodStats.totals[key] / paymentMethodStats.grandTotal) * 100) : 0}%
       </p>
       <p className="font-body text-[8px] text-primary-foreground/50 uppercase tracking-wider">{label}</p>
      </div>
     ))}
    </div>
   )}
  </div>
 </button>

 {/* ═══════════ FECHAMENTO DE CAIXA (DIA) ═══════════ */}
 <div className="relative overflow-hidden rounded-3xl border border-primary-foreground/[0.08] bg-gradient-to-br from-primary-foreground/[0.03] to-transparent">
 <div className="relative p-5 flex items-center gap-3">
 <span className="w-9 h-9 rounded-2xl bg-primary-foreground/[0.05] border border-primary-foreground/[0.08] flex items-center justify-center">
 <Wallet className="w-4 h-4 text-primary-foreground/95" />
 </span>
 <div>
 <span className="block font-heading text-[15px] font-semibold text-primary-foreground tracking-tight">Fechamento de Caixa</span>
 <span className="block font-body text-[10px] text-primary-foreground/75 uppercase tracking-[0.2em] mt-0.5">Resumo do dia</span>
 </div>
 </div>

 <div className="relative px-5 pb-5 space-y-5 animate-fade-in">
 {/* Navegador de dia */}
 <div className="space-y-2">
 <div className="flex items-center justify-between gap-2 p-1.5 rounded-2xl bg-primary-foreground/[0.03] border border-primary-foreground/[0.06]">
 <button onClick={() => { const d = new Date(caixaDate + "T12:00:00"); d.setDate(d.getDate() - 1); setCaixaDate(new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().split("T")[0]); }} className="w-9 h-9 rounded-xl hover:bg-primary-foreground/[0.05] flex items-center justify-center text-primary-foreground/85 hover:text-primary-foreground transition-all" aria-label="Dia anterior">
 <ChevronLeft className="w-4 h-4" />
 </button>
 <Popover>
 <PopoverTrigger asChild>
 <button
 type="button"
 aria-label="Abrir calendário para selecionar dia"
 className="flex-1 text-center cursor-pointer group rounded-xl py-1.5 hover:bg-primary-foreground/[0.04] transition-all focus:outline-none focus-visible:ring-2 focus-visible:ring-gold/40"
 >
 <span className="inline-flex items-center gap-2">
 <Calendar className="w-3.5 h-3.5 text-gold/70 group-hover:text-gold transition-colors" />
 <span className="font-heading text-[15px] font-semibold text-primary-foreground capitalize group-hover:text-gold transition-colors">
 {new Date(caixaDate + "T12:00:00").toLocaleDateString("pt-BR", { weekday: "long", day: "2-digit", month: "long" })}
 </span>
 </span>
 </button>
 </PopoverTrigger>
 <PopoverContent
 align="center"
 className="w-auto p-0 bg-background border border-gold/20 shadow-[0_20px_60px_-15px_hsl(40_40%_55%/0.35)] rounded-2xl overflow-hidden"
 >
 <CalendarPicker
 mode="single"
 locale={ptBR}
 selected={new Date(caixaDate + "T12:00:00")}
 onSelect={(d) => {
 if (!d) return;
 const y = d.getFullYear();
 const m = String(d.getMonth() + 1).padStart(2, "0");
 const day = String(d.getDate()).padStart(2, "0");
 setCaixaDate(`${y}-${m}-${day}`);
 }}
 initialFocus
 className="bg-background"
 />
 </PopoverContent>
 </Popover>
 <button onClick={() => { const d = new Date(caixaDate + "T12:00:00"); d.setDate(d.getDate() + 1); setCaixaDate(new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().split("T")[0]); }} className="w-9 h-9 rounded-xl hover:bg-primary-foreground/[0.05] flex items-center justify-center text-primary-foreground/85 hover:text-primary-foreground transition-all" aria-label="Próximo dia">
 <ChevronRight className="w-4 h-4" />
 </button>
 </div>

 <div className="flex gap-1.5 justify-center">
 {([{ label: "Ontem", offset: -1 }, { label: "Hoje", offset: 0 }, { label: "Amanhã", offset: 1 }]).map(({ label, offset }) => {
 const d = new Date(); d.setDate(d.getDate() + offset);
 const dateStr = new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().split("T")[0];
 const active = caixaDate === dateStr;
 return (
 <button key={label} onClick={() => setCaixaDate(dateStr)} className={`px-3 py-1 rounded-full font-body text-[10px] font-medium border transition-all ${active ? "bg-gold/10 text-gold border-gold/30" : "bg-primary-foreground/[0.02] text-primary-foreground/75 border-primary-foreground/[0.06] hover:border-gold/20 hover:text-primary-foreground/100"}`}>
 {label}
 </button>
 );
 })}
 </div>
 </div>

 {/* Hero number — recebido pela data financeira */}
 <div className="text-center py-4">
 <p className="font-body text-[10px] text-primary-foreground/75 uppercase tracking-[0.3em] mb-2">Recebido no dia</p>
 <p className="font-heading text-5xl font-bold bg-gradient-to-br from-gold via-gold to-gold/60 bg-clip-text text-transparent leading-none">
 {formatCurrency(caixaData.recebido)}
 </p>
 <p className="font-body text-[11px] text-primary-foreground/95 mt-2">
 de <span className="text-primary-foreground/95 font-medium">{formatCurrency(caixaData.total)}</span> previstos
 </p>
 {caixaData.recebidoAnteriormente > 0 && (
 <p className="font-body text-[10px] text-blue-300/90 mt-1">
 {formatCurrency(caixaData.recebidoAnteriormente)} dos atendimentos foram recebidos anteriormente
 </p>
 )}
 <div className="mt-4 max-w-[240px] mx-auto">
 <div className="h-1 rounded-full bg-primary-foreground/[0.06] overflow-hidden">
 <div className="h-full rounded-full bg-gradient-to-r from-gold/80 to-green-500/80 transition-all duration-700" style={{ width: `${Math.min(100, caixaData.progressPercent)}%` }} />
 </div>
 <p className="font-body text-[9px] text-primary-foreground/95 uppercase tracking-[0.2em] mt-2">
 {caixaData.progressPercent}% dos atendimentos já pagos
 </p>
 </div>
 </div>

 {/* Ticker */}
 <div className="grid grid-cols-3 rounded-2xl bg-primary-foreground/[0.02] border border-primary-foreground/[0.06] divide-x divide-primary-foreground/[0.06]">
 <div className="text-center py-3 px-2">
 <p className="font-heading text-xl font-bold text-primary-foreground">{caixaData.qtd}</p>
 <p className="font-body text-[9px] text-primary-foreground/95 uppercase tracking-widest mt-0.5">Atend.</p>
 </div>
 <div className="text-center py-3 px-2">
 <p className="font-heading text-xl font-bold text-rose">{formatCurrency(caixaData.pendente)}</p>
 <p className="font-body text-[9px] text-primary-foreground/95 uppercase tracking-widest mt-0.5">Pendente</p>
 </div>
 <div className="text-center py-3 px-2">
 <p className="font-heading text-xl font-bold text-orange-500">{caixaData.faltas}</p>
 <p className="font-body text-[9px] text-primary-foreground/95 uppercase tracking-widest mt-0.5">Faltas</p>
 </div>
 </div>

 {/* Comissão do dia */}
 <div className="relative overflow-hidden p-4 rounded-2xl bg-gradient-to-br from-purple-500/10 via-purple-500/[0.03] to-transparent border border-purple-500/20">
 <div className="absolute top-0 right-0 w-24 h-24 bg-purple-500/10 rounded-full blur-2xl" />
 <div className="relative flex items-center justify-between">
 <div>
 <p className="font-body text-[9px] text-purple-400/70 uppercase tracking-[0.25em] flex items-center gap-1.5">
 <Sparkles className="w-3 h-3" /> Sua comissão · {comissaoPct}%
 </p>
 <p className="font-heading text-2xl font-bold text-purple-300 mt-1">
 {formatCurrency(comissaoDia.total)}
 </p>
 </div>
 <div className="text-right">
 <p className="font-body text-[9px] text-purple-400/50 uppercase tracking-widest">A retirar</p>
 </div>
 </div>
 </div>

 {/* Atendimentos do dia */}
 {caixaData.items.length > 0 ? (
 <div>
 <p className="font-body text-[9px] text-primary-foreground/95 uppercase tracking-[0.25em] mb-3 px-1">Atendimentos do dia</p>
 <div className="space-y-1.5">
 {[...caixaData.items].sort((a, b) => a.horario.localeCompare(b.horario)).map((a) => {
 const pago = Number(a.valor_pago || 0) >= Number(a.valor);
 const parcial = Number(a.valor_pago || 0) > 0 && !pago;
 return (
 <div key={a.id} className="group relative flex items-center gap-3 p-3 rounded-2xl bg-primary-foreground/[0.02] border border-primary-foreground/[0.04] hover:border-gold/20 transition-all">
 <div className="flex flex-col items-center w-12 shrink-0">
 <span className="font-heading text-[13px] font-bold text-primary-foreground tabular-nums leading-none">{a.horario.slice(0, 5)}</span>
 <span className={`mt-1.5 w-1.5 h-1.5 rounded-full ${pago ? "bg-green-500" : parcial ? "bg-gold" : "bg-primary-foreground/20"}`} />
 </div>
 <div className="w-px h-10 bg-primary-foreground/[0.06]" />
 <div className="min-w-0 flex-1">
 <p className="font-body text-[12.5px] font-medium text-primary-foreground truncate">{getClientName(a.user_id, a.cliente_nome)}</p>
 <p className="font-body text-[10.5px] text-primary-foreground/75 truncate">{a.servico}</p>
 </div>
 <div className="text-right shrink-0">
 <p className="font-heading text-[13px] font-bold text-gold tabular-nums">{formatCurrency(Number(a.valor))}</p>
 {pago ? (
 <p className="font-body text-[9px] text-green-500 flex items-center justify-end gap-0.5 mt-0.5">
 <CheckCircle2 className="w-2.5 h-2.5" /> Pago
 </p>
 ) : parcial ? (
 <p className="font-body text-[9px] text-gold/80 mt-0.5">Sinal {formatCurrency(Number(a.valor_pago))}</p>
 ) : (
 <p className="font-body text-[9px] text-primary-foreground/95 flex items-center justify-end gap-0.5 mt-0.5">
 <Clock className="w-2.5 h-2.5" /> Pendente
 </p>
 )}
 </div>
 </div>
 );
 })}
 </div>
 </div>
 ) : (
 <div className="text-center py-8 rounded-2xl bg-primary-foreground/[0.02] border border-dashed border-primary-foreground/[0.08]">
 <p className="font-body text-[12px] text-primary-foreground/95">Nenhum atendimento neste dia</p>
 </div>
 )}
 </div>
 </div>

 {/* Filtro de período para a lista de pagamentos */}
 <div role="tablist" aria-label="Filtrar período dos pagamentos" className="flex gap-2 overflow-x-auto pb-1">
 {(() => {
 const filters = [
 { value: "hoje" as const, label: "Hoje" },
 { value: "semana" as const, label: "Semana" },
 { value: "mes" as const, label: "Mês" },
 { value: "personalizado" as const, label: "Custom" },
 ];
 return filters.map((f, idx) => {
 const active = period === f.value;
 return (
 <button
 key={f.value}
 role="tab"
 type="button"
 aria-pressed={active}
 aria-selected={active}
 aria-label={`Filtrar por ${f.label}`}
 tabIndex={active ? 0 : -1}
 onClick={() => setPeriod(f.value)}
 onKeyDown={(e) => {
 const tabs = e.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>('[role="tab"]');
 if (!tabs) return;
 if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
 e.preventDefault();
 const dir = e.key === "ArrowRight" ? 1 : -1;
 const nextIdx = (idx + dir + filters.length) % filters.length;
 setPeriod(filters[nextIdx].value);
 tabs[nextIdx]?.focus();
 }
 }}
 className={`relative px-4 py-2 rounded-full font-body text-[12px] font-semibold whitespace-nowrap border transition-all focus:outline-none focus-visible:ring-2 focus-visible:ring-gold/70 focus-visible:ring-offset-2 focus-visible:ring-offset-background ${
 active
 ? "bg-gradient-to-br from-gold/30 to-gold/10 text-gold border-gold/50 shadow-[0_0_18px_-4px_hsl(40_40%_55%/0.5)]"
 : "bg-primary-foreground/[0.04] text-primary-foreground/55 border-primary-foreground/[1.0] hover:border-gold/25 hover:text-primary-foreground hover:bg-primary-foreground/[0.06]"
 }`}
 >
 {f.label}
 </button>
 );
 });
 })()}
 </div>

 {period === "personalizado" && (
 <div className="flex gap-2 animate-fade-in">
 <input type="date" value={customStart} onChange={(e) => setCustomStart(e.target.value)}
 className="flex-1 px-3 py-2 rounded-xl bg-primary-foreground/[0.05] border border-primary-foreground/[0.06] text-primary-foreground font-body text-[12px] focus:outline-none focus:ring-2 focus:ring-gold/20" />
 <input type="date" value={customEnd} onChange={(e) => setCustomEnd(e.target.value)}
 className="flex-1 px-3 py-2 rounded-xl bg-primary-foreground/[0.05] border border-primary-foreground/[0.06] text-primary-foreground font-body text-[12px] focus:outline-none focus:ring-2 focus:ring-gold/20" />
 </div>
 )}

 {/* Lista de pagamentos */}
 <div className="relative overflow-hidden p-5 rounded-2xl bg-gradient-to-br from-primary-foreground/[0.05] via-primary-foreground/[0.02] to-transparent border border-primary-foreground/[0.1]">
 <div className="pointer-events-none absolute -top-16 -right-16 w-44 h-44 rounded-full bg-gold/5 blur-3xl" />
 <div className="relative flex items-center justify-between mb-3">
 <p className="font-body text-[12px] font-medium text-primary-foreground/65 uppercase tracking-[0.2em]">Todos os pagamentos</p>
 {filtered.length > 0 && (
 <span className="font-body text-[10px] font-medium text-primary-foreground/75 tabular-nums px-2 py-0.5 rounded-full bg-primary-foreground/[0.05] border border-primary-foreground/[0.08]">
 {filtered.length} {filtered.length === 1 ? "registro" : "registros"}
 </span>
 )}
 </div>
 <div
 className="relative space-y-1.5 max-h-[420px] overflow-y-auto pr-1.5 -mr-1.5 scrollbar-thin"
 style={{ scrollbarWidth: "thin", scrollbarColor: "hsl(var(--primary-foreground) / 0.15) transparent" }}
 >
 {filtered.map((a) => (
 <div key={a._movimentoId} className="flex items-center justify-between p-3 rounded-xl bg-primary-foreground/[0.03] border border-primary-foreground/[0.06] hover:border-gold/20 transition-all">
 <div className="min-w-0 flex-1">
 <p className="font-body text-[14px] font-semibold text-primary-foreground truncate">{getClientName(a.user_id, a.cliente_nome)}</p>
 <p className="font-body text-[11px] text-primary-foreground/75">{formatDateShort(a.data_fatura)} · {a.servico}</p>
 </div>
 <div className="text-right ml-2">
 <p className={`font-heading text-[14px] font-bold tabular-nums ${Number(a.valor_pago) >= 0 ? "text-green-400" : "text-rose"}`}>{formatCurrency(Number(a.valor_pago))}</p>
 <p className="font-body text-[10px] font-medium text-primary-foreground/60">
 {Number(a.valor_pago) >= 0 ? "Recebido" : "Estorno"}{a.inferido ? " · data inferida" : ""}
 </p>
 </div>
 </div>
 ))}
 {filtered.length === 0 && <p className="font-body text-[13px] text-primary-foreground/95 text-center py-6">Nenhum registro no período</p>}
 </div>
 </div>

 {/* ═══════════ MODAL: DETALHE DA COMISSÃO ═══════════ */}
 <Dialog open={showComissaoDetail} onOpenChange={setShowComissaoDetail}>
 <DialogContent className="max-w-md max-h-[85vh] overflow-hidden flex flex-col border-purple-500/20 p-0 [&>button]:text-primary-foreground/95 [&>button]:hover:text-primary-foreground">
 <div className="relative overflow-hidden">
 <div className="pointer-events-none absolute -top-16 -right-12 w-48 h-48 rounded-full bg-purple-500/15 blur-3xl" />
 <div className="pointer-events-none absolute -bottom-16 -left-12 w-40 h-40 rounded-full bg-gold/10 blur-3xl" />
 <DialogHeader className="relative px-5 pt-5 pb-3 border-b border-primary-foreground/[0.06]">
 <div className="flex items-center gap-3">
 <span className="w-10 h-10 rounded-2xl bg-purple-500/15 border border-purple-500/25 flex items-center justify-center shadow-[0_0_18px_-4px_hsl(280_70%_60%/0.5)]">
 <Calculator className="w-4 h-4 text-purple-300" />
 </span>
 <div>
 <DialogTitle className="font-heading text-[16px] font-bold text-primary-foreground tracking-tight">
 Comissão Acumulada
 </DialogTitle>
 </div>
 </div>
 </DialogHeader>
  <div className="flex-1 min-h-0 overflow-y-auto px-4 py-3 space-y-3">
    {/* Resumo principal */}
    <div className="flex bg-primary-foreground/[0.02] border border-primary-foreground/[0.06] rounded-xl p-5 md:p-6 relative overflow-hidden group items-center justify-center">
      <div className="absolute top-0 right-0 w-32 h-32 bg-purple-500/5 rounded-full blur-2xl -mr-16 -mt-16 transition-all group-hover:bg-purple-500/10" />
      <div className="absolute bottom-0 left-0 w-24 h-24 bg-purple-500/5 rounded-full blur-2xl -ml-12 -mb-12" />
      <div className="text-center relative z-10">
        <p className="font-body text-[9px] md:text-[10px] font-bold text-purple-300/70 uppercase tracking-[0.2em] mb-1.5">Acumulado disponível</p>
        <p className="font-heading text-3xl md:text-4xl font-bold text-purple-300 tracking-tight drop-shadow-[0_0_15px_rgba(216,180,254,0.4)]">{formatCurrency(comissaoAcumulada.disponivel)}</p>
        <p className="font-body text-[9px] text-purple-400/60 mt-1.5">{formatCurrency(comissaoAcumulada.gerada)} gerada &middot; {formatCurrency(comissaoAcumulada.retirada)} retirado</p>
      </div>
    </div>

    {/* Retiradas */}
    <div className="space-y-2">
      <div className="flex items-center justify-between mb-1">
        <p className="font-body text-[10px] text-primary-foreground/90 uppercase tracking-wider px-1 font-semibold">Retiradas (todos os ciclos)</p>
        <button 
          onClick={() => setShowRetiradaModal(true)}
          className="flex items-center gap-1 px-2.5 py-1 rounded-lg bg-purple-500/20 hover:bg-purple-500/30 border border-purple-500/30 transition-all group"
        >
          <span className="font-body text-[9px] font-bold text-purple-200 uppercase tracking-wider">Nova Retirada</span>
          <Plus className="w-3 h-3 text-purple-200 group-hover:scale-110 transition-transform" />
        </button>
      </div>
      
      {despesas.filter(d => d.tipo === "comissao" && d.data_vencimento >= ciclo.startISO && d.data_vencimento <= ciclo.endISO).length > 0 ? (
        <div className="space-y-1.5 max-h-[160px] overflow-y-auto pr-1 custom-scrollbar">
          {despesas.filter(d => d.tipo === "comissao" && d.data_vencimento >= ciclo.startISO && d.data_vencimento <= ciclo.endISO).sort((a, b) => b.data_vencimento.localeCompare(a.data_vencimento)).map((d, i) => (
            <div key={i} className="flex items-center justify-between p-2.5 rounded-lg bg-primary-foreground/[0.04] border border-primary-foreground/[0.08] shadow-sm hover:bg-primary-foreground/[0.06] transition-colors">
              <div>
                <p className="font-body text-[11px] font-semibold text-primary-foreground/95 leading-none">{d.observacao || "Retirada pessoal"}</p>
                <p className="font-body text-[9px] text-primary-foreground/60 mt-1">{formatDateShort(d.data_vencimento)}</p>
              </div>
              <p className="font-heading text-[13px] font-bold text-green-400 drop-shadow-sm leading-none">{formatCurrency(Number(d.valor))}</p>
            </div>
          ))}
        </div>
      ) : (
        <p className="text-center font-body text-[10px] text-primary-foreground/50 py-3 border border-dashed border-primary-foreground/20 rounded-lg bg-primary-foreground/[0.02]">Nenhuma retirada</p>
      )}
    </div>

 {/* Métricas do cálculo */}
 <div className="grid grid-cols-3 gap-1.5">
 <div className="p-2 rounded-xl bg-green-500/[0.06] border border-green-500/15">
 <p className="font-body text-[8.5px] text-primary-foreground/75 uppercase tracking-wider">Base</p>
 <p className="font-heading text-[13px] font-bold text-green-400 tabular-nums leading-tight mt-0.5">{formatCurrency(cicloStats.baseComissao)}</p>
 </div>
 <div className="p-2 rounded-xl bg-purple-500/[0.06] border border-purple-500/15 relative">
 <p className="font-body text-[8.5px] text-primary-foreground/75 uppercase tracking-wider">Taxa</p>
 {editingComissao ? (
 <div className="flex items-center gap-1 mt-0.5">
 <input
 type="number"
 min={0}
 max={100}
 step={1}
 value={tempComissao}
 onChange={(e) => setTempComissao(e.target.value)}
 onKeyDown={(e) => { if (e.key === "Enter") saveComissao(); if (e.key === "Escape") setEditingComissao(false); }}
 autoFocus
 className="w-12 bg-purple-500/10 border border-purple-400/30 rounded px-1 py-0.5 font-heading text-[13px] font-bold text-purple-200 tabular-nums focus:outline-none focus:border-purple-400"
 />
 <button type="button" onClick={saveComissao} className="w-5 h-5 rounded bg-green-500/20 hover:bg-green-500/40 flex items-center justify-center" aria-label="Salvar">
 <Check className="w-3 h-3 text-green-300" />
 </button>
 <button type="button" onClick={() => { setEditingComissao(false); setTempComissao(comissaoPct.toString()); }} className="w-5 h-5 rounded bg-red-500/20 hover:bg-red-500/40 flex items-center justify-center" aria-label="Cancelar">
 <X className="w-3 h-3 text-red-300" />
 </button>
 </div>
 ) : (
 <button
 type="button"
 onClick={() => { setTempComissao(comissaoPct.toString()); setEditingComissao(true); }}
 className="mt-0.5 flex items-center gap-1.5 group"
 aria-label="Alterar % de comissão"
 >
 <span className="font-heading text-[13px] font-bold text-purple-300 tabular-nums leading-tight">{comissaoPct}%</span>
 <Pencil className="w-3 h-3 text-purple-300/50 group-hover:text-purple-200 transition-colors" />
 </button>
 )}
 </div>
 <div className="p-2 rounded-xl bg-gold/[0.06] border border-gold/15">
 <p className="font-body text-[8.5px] text-primary-foreground/75 uppercase tracking-wider">Dias</p>
 <p className="font-heading text-[13px] font-bold text-gold tabular-nums leading-tight mt-0.5">{comissaoBreakdown.length}</p>
 </div>
 </div>

 {/* Detalhamento por dia */}
 <div>
 <div className="flex items-center justify-between mb-2">
 <p className="font-body text-[10px] text-primary-foreground/75 uppercase tracking-[0.2em] font-medium flex items-center gap-1.5">
 <TrendingUp className="w-3 h-3 text-gold/70" /> Dias que entraram
 </p>
 <span className="font-body text-[10px] text-primary-foreground/95 tabular-nums">{cicloStats.qtd} atend.</span>
 </div>
 {comissaoBreakdown.length === 0 ? (
 <div className="p-6 rounded-xl bg-primary-foreground/[0.02] border border-primary-foreground/[0.06] text-center">
 <p className="font-body text-[12px] text-primary-foreground/95">Nenhum pagamento recebido neste ciclo ainda.</p>
 </div>
 ) : (
 <div className="space-y-1.5 max-h-[260px] overflow-y-auto pr-1 custom-scrollbar">
 {comissaoBreakdown.map((d) => {
 const movimentosDoDia = faturasFinanceiras.filter((f) => f.data_fatura === d.date);
 const dayBase = movimentosDoDia
   .filter((f) => f.observacao !== "SEM_COMISSAO" && f.servico !== "Gorjeta")
   .reduce((s, f) => s + Number(f.valor_pago || 0), 0);
 const dayGorjetas = movimentosDoDia
   .filter((f) => f.servico === "Gorjeta")
   .reduce((s, f) => s + Number(f.valor_pago || 0), 0);
 const dayRate = getCommissionRateForDate(d.date, comissaoHistory, comissaoPct);
 const dayComm = dayBase * (dayRate / 100) + dayGorjetas;
 return (
 <div key={d.date} className="flex items-center justify-between p-2.5 rounded-xl bg-primary-foreground/[0.03] border border-primary-foreground/[0.05] hover:border-purple-500/20 transition-all">
 <div className="flex items-center gap-2 min-w-0">
 <span className="w-7 h-7 rounded-lg bg-gold/10 border border-gold/15 flex items-center justify-center shrink-0">
 <Calendar className="w-3 h-3 text-gold/70" />
 </span>
 <div className="min-w-0">
 <p className="font-heading text-[12px] font-semibold text-primary-foreground capitalize tabular-nums leading-tight">
 {new Date(d.date + "T12:00:00").toLocaleDateString("pt-BR", { weekday: "short", day: "2-digit", month: "short" })}
 </p>
 <p className="font-body text-[10px] text-primary-foreground/75 mt-0.5">
 {d.qtd} {d.qtd === 1 ? "atend." : "atend."} · <span className="text-green-400/80 tabular-nums">{formatCurrency(d.recebido)}</span>
 </p>
 </div>
 </div>
 <div className="text-right shrink-0">
 <p className="font-body text-[8.5px] text-purple-300/60 uppercase tracking-wider">Comissão</p>
 <p className="font-heading text-[13px] font-bold text-purple-300 tabular-nums leading-tight">
 {formatCurrency(dayComm)}
 </p>
 </div>
 </div>
 );
 })}
 </div>
 )}
 </div>
 </div>
 </div>
 </DialogContent>
 </Dialog>

 {/* ═══════════ MODAL: FORMAS DE PAGAMENTO DO CICLO ═══════════ */}
 <Dialog open={showPaymentMethodModal} onOpenChange={setShowPaymentMethodModal}>
  <DialogContent className="max-w-md max-h-[85vh] overflow-hidden flex flex-col border-gold/20 p-0 [&>button]:text-primary-foreground/95 [&>button]:hover:text-primary-foreground">
    <div className="relative overflow-hidden flex flex-col h-full flex-1">
     <div className="pointer-events-none absolute -top-16 -right-12 w-48 h-48 rounded-full bg-emerald-500/10 blur-3xl" />
     <div className="pointer-events-none absolute -bottom-16 -left-12 w-40 h-40 rounded-full bg-blue-500/10 blur-3xl" />
    <DialogHeader className="relative px-5 pt-5 pb-3 border-b border-primary-foreground/[0.06] shrink-0">
     <div className="flex items-center gap-3">
      <span className="w-10 h-10 rounded-2xl bg-gold/10 border border-gold/20 flex items-center justify-center">
       <DollarSign className="w-4 h-4 text-gold" />
      </span>
      <div>
       <DialogTitle className="font-heading text-[16px] font-bold text-primary-foreground tracking-tight">
        Formas de Pagamento
       </DialogTitle>
       <p className="font-body text-[10px] text-primary-foreground/60 uppercase tracking-wider mt-0.5">
        {fmtShort(ciclo.startDate)} → {fmtShort(ciclo.endDate)}
       </p>
      </div>
     </div>
    </DialogHeader>

    <div className="flex-1 overflow-y-auto px-4 py-4 space-y-4 pb-12">
     {/* Resumo hero */}
     <div className="grid grid-cols-3 gap-2">
      {([
       { key: "pix", label: "PIX", icon: <img src={pixIcon} alt="PIX" className="w-6 h-6 opacity-90" />, bgColor: "bg-emerald-500/10", borderColor: "border-emerald-500/25", textColor: "text-emerald-400", glowColor: "drop-shadow-[0_0_8px_hsl(160_70%_55%/0.5)]" },
       { key: "cartao", label: "Cartão", icon: <CreditCard className="w-6 h-6 text-blue-400" />, bgColor: "bg-blue-500/10", borderColor: "border-blue-500/25", textColor: "text-blue-400", glowColor: "drop-shadow-[0_0_8px_hsl(215_80%_65%/0.5)]" },
       { key: "dinheiro", label: "Dinheiro", icon: <Banknote className="w-6 h-6 text-gold" />, bgColor: "bg-gold/10", borderColor: "border-gold/25", textColor: "text-gold", glowColor: "drop-shadow-[0_0_8px_hsl(40_60%_60%/0.5)]" },
      ] as const).map(({ key, label, icon, bgColor, borderColor, textColor, glowColor }) => {
       const val = paymentMethodStats.totals[key];
       const cnt = paymentMethodStats.counts[key];
       const pct = paymentMethodStats.grandTotal > 0 ? Math.round((val / paymentMethodStats.grandTotal) * 100) : 0;
       return (
        <div key={key} className={`p-3 rounded-2xl ${bgColor} border ${borderColor} flex flex-col items-center text-center gap-1`}>
         <span className="flex items-center justify-center w-8 h-8 mb-1">{icon}</span>
         <p className="font-body text-[9px] text-primary-foreground/60 uppercase tracking-wider">{label}</p>
         <p className={`font-heading text-[13px] font-bold tabular-nums ${textColor} ${glowColor} leading-tight`}>{formatCurrency(val)}</p>
         <p className="font-body text-[9px] text-primary-foreground/50">{pct}% · {cnt} pag.</p>
        </div>
       );
      })}
     </div>

     {/* Barra visual comparativa */}
     {paymentMethodStats.grandTotal > 0 && (
      <div className="p-3 rounded-2xl bg-primary-foreground/[0.03] border border-primary-foreground/[0.06]">
       <p className="font-body text-[9px] text-primary-foreground/60 uppercase tracking-wider mb-2 font-semibold">Distribuição do ciclo</p>
       <div className="flex h-3 rounded-full overflow-hidden gap-0.5">
        {([
         { key: "pix", color: "bg-emerald-400" },
         { key: "cartao", color: "bg-blue-400" },
         { key: "dinheiro", color: "bg-gold" },
         { key: "outro", color: "bg-primary-foreground/20" },
        ] as const).map(({ key, color }) => {
         const pct = paymentMethodStats.grandTotal > 0 ? (paymentMethodStats.totals[key] / paymentMethodStats.grandTotal) * 100 : 0;
         if (pct <= 0) return null;
         return <div key={key} className={`h-full rounded-sm ${color} transition-all`} style={{ width: `${pct}%` }} />;
        })}
       </div>
      </div>
     )}

     {/* Lista detalhada por forma */}
     {([
      { key: "pix", label: "PIX", icon: <img src={pixIcon} alt="PIX" className="w-3.5 h-3.5 opacity-90" />, textColor: "text-emerald-400", borderColor: "border-emerald-500/20", headerBg: "bg-emerald-500/[0.05]" },
      { key: "cartao", label: "Cartão", icon: <CreditCard className="w-3.5 h-3.5 text-blue-400" />, textColor: "text-blue-400", borderColor: "border-blue-500/20", headerBg: "bg-blue-500/[0.05]" },
      { key: "dinheiro", label: "Dinheiro", icon: <Banknote className="w-3.5 h-3.5 text-gold" />, textColor: "text-gold", borderColor: "border-gold/20", headerBg: "bg-gold/[0.05]" },
     ] as const).map(({ key, label, icon, textColor, borderColor, headerBg }) => {
      const list = paymentMethodStats.items[key];
      if (!list || list.length === 0) return null;
      return (
       <div key={key} className={`rounded-2xl border ${borderColor} overflow-hidden`}>
        <div className={`${headerBg} px-4 py-2.5 flex items-center justify-between`}>
         <span className="font-body text-[10px] font-bold text-primary-foreground/85 uppercase tracking-wider flex items-center gap-1.5">
          {icon} {label}
         </span>
         <span className={`font-heading text-[12px] font-bold tabular-nums ${textColor}`}>{formatCurrency(paymentMethodStats.totals[key])}</span>
        </div>
        <div className="divide-y divide-primary-foreground/[0.05] max-h-[180px] overflow-y-auto">
         {[...list].sort((a: any, b: any) => b.data_fatura.localeCompare(a.data_fatura)).map((a: any) => (
          <div key={a._movimentoId} className="flex items-center justify-between px-4 py-2.5 hover:bg-primary-foreground/[0.03] transition-colors">
           <div className="min-w-0 flex-1">
            <p className="font-body text-[12px] font-semibold text-primary-foreground truncate">{getClientName(a.user_id, a.cliente_nome)}</p>
            <p className="font-body text-[10px] text-primary-foreground/55 truncate">{formatDateShort(a.data_fatura)} · {a.servico}</p>
           </div>
           <p className={`font-heading text-[12px] font-bold tabular-nums ml-2 shrink-0 ${textColor}`}>{formatCurrency(Number(a.valor_pago || 0))}</p>
          </div>
         ))}
        </div>
       </div>
      );
     })}

     {paymentMethodStats.grandTotal === 0 && (
      <div className="text-center py-10 rounded-2xl bg-primary-foreground/[0.02] border border-dashed border-primary-foreground/[0.08]">
       <p className="font-body text-[13px] text-primary-foreground/50">Nenhum pagamento registrado neste ciclo</p>
      </div>
     )}
    </div>
   </div>
  </DialogContent>
 </Dialog>

  <Dialog open={showRetiradaModal} onOpenChange={setShowRetiradaModal}>
    <DialogContent className="max-w-[340px] w-[calc(100vw-2rem)] rounded-3xl bg-[#121212] border-primary-foreground/[0.15] p-0 overflow-hidden shadow-[0_0_50px_-12px_hsl(280_70%_60%/0.3)]">
      <DialogHeader className="relative px-6 pt-6 pb-4 border-b border-primary-foreground/[0.08] bg-primary-foreground/[0.03]">
        <div className="pointer-events-none absolute -top-16 -right-12 w-48 h-48 rounded-full bg-purple-500/20 blur-3xl" />
        <DialogTitle className="font-heading text-[18px] font-bold text-white flex items-center gap-2.5 relative z-10 tracking-tight drop-shadow-sm">
          <Wallet className="w-5 h-5 text-purple-400 drop-shadow-md" /> Nova Retirada
        </DialogTitle>
      </DialogHeader>
      <div className="px-6 py-6 space-y-5 relative z-10 bg-gradient-to-b from-transparent to-[#0a0a0a]/50">
        <div className="space-y-2">
          <label className="font-body text-[11px] font-bold text-primary-foreground/90 uppercase tracking-widest ml-0.5 drop-shadow-sm">Valor do Saque (R$)</label>
          <div className="relative">
            <DollarSign className="absolute left-3.5 top-1/2 -translate-y-1/2 w-4.5 h-4.5 text-green-400" />
            <input
              type="number"
              step="0.01"
              placeholder="0.00"
              value={retiradaValor}
              onChange={(e) => setRetiradaValor(e.target.value)}
              className="w-full bg-primary-foreground/[0.05] border border-primary-foreground/[0.15] rounded-2xl py-3 pl-10 pr-4 text-green-400 font-heading text-[20px] font-bold focus:outline-none focus:border-purple-400 focus:ring-1 focus:ring-purple-400/50 transition-all placeholder:text-primary-foreground/20 shadow-inner"
            />
          </div>
          <p className="font-body text-[11px] text-primary-foreground/70 text-right mt-1 font-medium">
            Disponível (acumulado): <span className="text-purple-300 font-bold drop-shadow-sm">{formatCurrency(comissaoAcumulada.disponivel)}</span>
          </p>
        </div>
        <div className="space-y-2">
          <label className="font-body text-[11px] font-bold text-primary-foreground/90 uppercase tracking-widest ml-0.5 drop-shadow-sm">Justificativa <span className="text-primary-foreground/40 font-normal normal-case text-[10px]">(Opcional)</span></label>
          <div className="relative">
            <FileText className="absolute left-3.5 top-1/2 -translate-y-1/2 w-4.5 h-4.5 text-primary-foreground/40" />
            <input
              type="text"
              placeholder="Ex: Saque da semana"
              value={retiradaJustificativa}
              onChange={(e) => setRetiradaJustificativa(e.target.value)}
              className="w-full bg-primary-foreground/[0.05] border border-primary-foreground/[0.15] rounded-2xl py-3 pl-10 pr-4 text-white font-body text-[14px] focus:outline-none focus:border-purple-400 focus:ring-1 focus:ring-purple-400/50 transition-all placeholder:text-primary-foreground/20 shadow-inner"
            />
          </div>
        </div>
        <div className="pt-3">
          <button
            onClick={handleRetirarComissao}
            disabled={salvandoRetirada}
            className={`w-full py-3.5 rounded-2xl font-body text-[13px] font-bold uppercase tracking-widest transition-all flex items-center justify-center gap-2 ${
              salvandoRetirada ? "opacity-50 cursor-not-allowed bg-purple-500/30 text-purple-200" : "bg-purple-500 text-white hover:bg-purple-400 shadow-[0_0_20px_hsl(280_70%_60%/0.4)] hover:shadow-[0_0_30px_hsl(280_70%_60%/0.6)] hover:-translate-y-0.5"
            }`}
          >
            {salvandoRetirada ? "Salvando..." : <><Check className="w-4.5 h-4.5 drop-shadow-md" /> Confirmar Retirada</>}
          </button>
        </div>
      </div>
    </DialogContent>
  </Dialog>
 <NovaTransacaoModal open={modalConfig.open} onOpenChange={(open) => setModalConfig(prev => ({...prev, open}))} initialTab={modalConfig.tab} onSuccess={() => window.location.reload()} />
 </div>
 );
};

export default CaixaTab;
