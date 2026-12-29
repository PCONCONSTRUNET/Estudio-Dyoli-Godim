import type { ReactNode } from "react";
import { CalendarDays, Check, Clock, Edit2, Link2, Loader2, Sparkles, User } from "lucide-react";
import ClienteAvatar from "@/components/ClienteAvatar";
import WhatsAppIcon from "@/components/icons/WhatsAppIcon";

export interface AgendamentoVisualData {
  id: string;
  servico: string;
  variacao?: string | null;
  data_agendamento: string;
  horario: string;
  duracao_minutos?: number | null;
  valor: number;
  valor_pago?: number | null;
  valor_desconto_credito?: number | null;
  valor_gorjeta?: number | null;
  valor_troco?: number | null;
  valor_credito?: number | null;
  status: string;
  origem?: string | null;
  observacao?: string | null;
  created_at: string;
  foi_estendido?: boolean;
}

const STATUS: Record<string, { label: string; dot: string; pill: string }> = {
  confirmado: { label: "Confirmado", dot: "bg-sky-400", pill: "bg-sky-400/15 text-sky-300" },
  concluido: { label: "Concluído", dot: "bg-emerald-400", pill: "bg-emerald-400/15 text-emerald-300" },
  cancelado: { label: "Cancelado", dot: "bg-red-400", pill: "bg-red-400/15 text-red-300" },
  falta: { label: "Não veio", dot: "bg-orange-400", pill: "bg-orange-400/15 text-orange-300" },
};
const getStatus = (s: string) =>
  STATUS[s] || { label: s, dot: "bg-white/40", pill: "bg-white/10 text-white/70" };

const ORIGEM: Record<string, string> = {
  whatsapp_bot: "WhatsApp",
  admin_manual: "Presencial",
  app: "App",
};

const brl = (v: number) => v.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });

const formatDuracao = (min: number) => {
  const h = Math.floor(min / 60);
  const m = min % 60;
  return h ? `${h}h${m ? String(m).padStart(2, "0") : ""}` : `${m}min`;
};

const resumoPagamento = (a: AgendamentoVisualData) => {
  const total = Number(a.valor || 0);
  const pago = Number(a.valor_pago || 0);
  const credito = Number(a.valor_desconto_credito || 0);
  const restante = Math.max(0, Math.round((total - pago - credito) * 100) / 100);
  const progresso = total > 0 ? Math.min(100, ((pago + credito) / total) * 100) : 100;
  return { total, pago, credito, restante, progresso };
};

/** Conteúdo do cartão na linha do tempo da agenda. */
export const AgendamentoCardContent = ({
  a,
  clientName,
  endTime,
}: {
  a: AgendamentoVisualData;
  clientName: string;
  endTime: string;
}) => {
  const st = getStatus(a.status);
  const inativo = a.status === "cancelado" || a.status === "falta";
  const { total, restante } = resumoPagamento(a);
  return (
    <div className={`flex h-full min-w-0 items-center gap-3 py-3 pl-4 pr-3 ${inativo ? "opacity-60" : ""}`}>
      <ClienteAvatar nome={clientName} className="hidden h-10 w-10 text-[13px] sm:flex" />
      <div className="min-w-0 flex-1">
        <p className="flex items-center gap-1.5 font-body text-[12px] text-primary-foreground/70">
          <span className="shrink-0 whitespace-nowrap font-semibold tabular-nums text-primary-foreground">
            {a.horario} – {endTime}
          </span>
          <span className="truncate">· {formatDuracao(a.duracao_minutos || 60)}</span>
          {a.origem === "whatsapp_bot" && (
            <span className="text-green-400" title="Agendado pelo WhatsApp">
              <WhatsAppIcon className="h-3 w-3" />
            </span>
          )}
        </p>
        <p className="mt-0.5 truncate font-heading text-[15px] font-semibold text-primary-foreground">{clientName}</p>
        <p className="truncate font-body text-[12px] text-primary-foreground/60">
          {a.servico}
          {a.variacao ? ` · ${a.variacao}` : ""}
        </p>
      </div>
      <div className="flex shrink-0 flex-col items-end gap-1.5">
        <span className={`font-heading text-[15px] font-semibold tabular-nums text-primary-foreground ${inativo ? "line-through" : ""}`}>
          {brl(total)}
        </span>
        {inativo ? (
          <span className={`rounded-full px-2 py-0.5 font-body text-[11px] font-medium ${st.pill}`}>{st.label}</span>
        ) : restante > 0 ? (
          <span className="rounded-full bg-amber-400/15 px-2 py-0.5 font-body text-[11px] font-medium tabular-nums text-amber-300">
            Falta {brl(restante)}
          </span>
        ) : (
          <span className="inline-flex items-center gap-1 rounded-full bg-emerald-400/15 px-2 py-0.5 font-body text-[11px] font-medium text-emerald-300">
            <Check className="h-3 w-3" /> Pago
          </span>
        )}
      </div>
    </div>
  );
};

const Linha = ({ label, valor, cor = "text-primary-foreground" }: { label: string; valor: string; cor?: string }) => (
  <div className="flex items-center justify-between gap-3 font-body text-[13px]">
    <span className="text-primary-foreground/60">{label}</span>
    <span className={`text-right font-medium tabular-nums ${cor}`}>{valor}</span>
  </div>
);

const Acao = ({ icon, label, onClick }: { icon: ReactNode; label: string; onClick: () => void }) => (
  <button
    type="button"
    onClick={onClick}
    className="ios-press flex flex-1 flex-col items-center justify-center gap-1.5 rounded-2xl bg-primary-foreground/[0.06] px-2 py-3 font-body text-[12px] font-medium text-primary-foreground/85 hover:bg-primary-foreground/[0.1] hover:text-primary-foreground"
  >
    <span className="text-brand-soft">{icon}</span>
    {label}
  </button>
);

/** Conteúdo da janela de detalhes. O título acessível fica no DialogHeader de quem usa. */
export const AgendamentoDetalhes = ({
  a,
  clientName,
  endTime,
  formaPagamento,
  whatsapp,
  enviando,
  onEnviarConfirmacao,
  onEditar,
  onGerarLink,
  onVerPerfil,
}: {
  a: AgendamentoVisualData;
  clientName: string;
  endTime: string;
  formaPagamento: string;
  whatsapp?: { label: string; href: string } | null;
  enviando: boolean;
  onEnviarConfirmacao: () => void;
  onEditar: () => void;
  onGerarLink: () => void;
  onVerPerfil?: () => void;
}) => {
  const st = getStatus(a.status);
  const inativo = a.status === "cancelado" || a.status === "falta";
  const { total, pago, credito, restante, progresso } = resumoPagamento(a);
  const data = new Date(`${a.data_agendamento}T12:00:00`)
    .toLocaleDateString("pt-BR", { weekday: "long", day: "numeric", month: "long" });
  const gorjeta = Number(a.valor_gorjeta || 0);
  const troco = Number(a.valor_troco || 0);
  const creditoConcedido = Number(a.valor_credito || 0);

  return (
    <div>
      {/* Cliente */}
      <div className="bg-gradient-to-b from-brand/25 to-transparent px-5 pb-5 pt-7 text-center">
        <ClienteAvatar nome={clientName} className="mx-auto h-16 w-16 text-[20px] shadow-lg shadow-brand/30" />
        <p className="mt-3 break-words font-heading text-[20px] font-semibold leading-tight text-primary-foreground">{clientName}</p>
        {whatsapp && (
          <a
            href={whatsapp.href}
            target="_blank"
            rel="noreferrer"
            className="mt-1.5 inline-flex items-center gap-1.5 font-body text-[13px] text-green-400 hover:text-green-300"
          >
            <WhatsAppIcon className="h-3.5 w-3.5" />
            {whatsapp.label}
          </a>
        )}
        <div className="mt-3">
          <span className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 font-body text-[12px] font-medium ${st.pill}`}>
            <span className={`h-1.5 w-1.5 rounded-full ${st.dot}`} />
            {st.label}
          </span>
        </div>
      </div>

      <div className="space-y-3 px-4 pb-4 sm:px-5 sm:pb-5">
        {/* Atendimento */}
        <div className="space-y-3 rounded-2xl bg-primary-foreground/[0.05] p-4 font-body text-[14px] text-primary-foreground">
          <div className="flex items-start gap-3">
            <Sparkles className="mt-0.5 h-4 w-4 shrink-0 text-gold" />
            <p className="min-w-0 break-words font-medium">
              {a.servico}
              {a.variacao ? ` · ${a.variacao}` : ""}
            </p>
          </div>
          <div className="flex items-center gap-3">
            <CalendarDays className="h-4 w-4 shrink-0 text-gold" />
            <p className="first-letter:uppercase">{data}</p>
          </div>
          <div className="flex items-center gap-3">
            <Clock className="h-4 w-4 shrink-0 text-gold" />
            <p className="tabular-nums">
              {a.horario} – {endTime}
              <span className="text-primary-foreground/55">
                {" "}· {formatDuracao(a.duracao_minutos || 60)}
                {a.foi_estendido ? " (estendido)" : ""}
              </span>
            </p>
          </div>
        </div>

        {a.observacao && (
          <div className="rounded-2xl bg-amber-400/10 p-4">
            <p className="mb-1 font-body text-[12px] font-medium text-amber-300">Observações</p>
            <p className="whitespace-pre-wrap break-words font-body text-[13px] leading-relaxed text-primary-foreground/90">{a.observacao}</p>
          </div>
        )}

        {/* Pagamento */}
        <div className="rounded-2xl bg-primary-foreground/[0.05] p-4">
          <div className="flex items-end justify-between gap-3">
            <div>
              <p className="font-body text-[12px] text-primary-foreground/60">
                {inativo ? "Valor do serviço" : restante > 0 ? "Falta receber" : "Tudo pago"}
              </p>
              <p
                className={`mt-0.5 font-heading text-[26px] font-semibold leading-none tabular-nums ${
                  inativo ? "text-primary-foreground/70" : restante > 0 ? "text-amber-300" : "text-emerald-300"
                }`}
              >
                {brl(!inativo && restante > 0 ? restante : total)}
              </p>
            </div>
            <p className="text-right font-body text-[12px] text-primary-foreground/60">{formaPagamento}</p>
          </div>
          <div className="mt-3 h-1.5 overflow-hidden rounded-full bg-primary-foreground/10">
            <div className="h-full rounded-full bg-emerald-400" style={{ width: `${progresso}%` }} />
          </div>
          <div className="mt-3 space-y-1.5">
            <Linha label="Valor total" valor={brl(total)} />
            <Linha label="Já recebido" valor={brl(pago)} cor="text-emerald-300" />
            {credito > 0 && <Linha label="Pago com crédito" valor={brl(credito)} cor="text-sky-300" />}
            {gorjeta > 0 && <Linha label="Gorjeta (extra)" valor={brl(gorjeta)} />}
            {troco > 0 && <Linha label="Troco pago" valor={brl(troco)} />}
            {creditoConcedido > 0 && <Linha label="Crédito concedido" valor={brl(creditoConcedido)} />}
          </div>
        </div>

        {/* Ações */}
        {!inativo && (
          <button
            type="button"
            onClick={onEnviarConfirmacao}
            disabled={enviando}
            className="ios-press flex w-full items-center justify-center gap-2 rounded-2xl bg-brand px-4 py-3.5 font-body text-[14px] font-semibold text-white hover:bg-brand/90 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {enviando ? <Loader2 className="h-4 w-4 animate-spin" /> : <WhatsAppIcon className="h-4 w-4" />}
            {enviando ? "Enviando confirmação..." : "Enviar confirmação"}
          </button>
        )}
        <div className="flex gap-2">
          <Acao icon={<Edit2 className="h-4 w-4" />} label="Editar" onClick={onEditar} />
          {!inativo && <Acao icon={<Link2 className="h-4 w-4" />} label="Gerar link" onClick={onGerarLink} />}
          {onVerPerfil && <Acao icon={<User className="h-4 w-4" />} label="Ver perfil" onClick={onVerPerfil} />}
        </div>

        <p className="pt-1 text-center font-body text-[11px] text-primary-foreground/50">
          {a.origem && ORIGEM[a.origem] ? `${ORIGEM[a.origem]} · ` : ""}
          Criado em {new Date(a.created_at).toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" })} · {a.id.slice(0, 8)}
        </p>
      </div>
    </div>
  );
};
