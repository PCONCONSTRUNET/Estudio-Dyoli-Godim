-- Agenda sem conflitos
-- 1. Reagendar move o bloqueio (antes o horário antigo ficava preso).
-- 2. App e robô não conseguem reservar um horário já ocupado (o painel ainda pode fazer encaixe).
-- 3. Lançamentos financeiros (crédito, entrada manual, dívida, link) não ocupam a agenda.
-- 4. Reservas com pagamento abandonado são liberadas automaticamente.
-- 5. Reconstrói os bloqueios de hoje em diante. Bloqueios manuais não são alterados.

CREATE OR REPLACE FUNCTION public.agendamento_ocupa_agenda(p_status text, p_servico text, p_origem text)
RETURNS boolean
LANGUAGE sql IMMUTABLE
SET search_path = public
AS $$
  SELECT COALESCE(p_status, '') IN ('pendente', 'confirmado', 'concluido', 'aguardando_pagamento')
     AND COALESCE(p_origem, '') <> 'link_pagamento'
     AND COALESCE(p_servico, '') NOT IN ('Adição de Crédito', 'Entrada Manual')
     AND COALESCE(p_servico, '') NOT LIKE 'Pagamento de Dívida%';
$$;

CREATE OR REPLACE FUNCTION public.horario_em_minutos(p_horario text)
RETURNS integer
LANGUAGE sql IMMUTABLE
SET search_path = public
AS $$
  SELECT CASE WHEN p_horario ~ '^\d{1,2}:\d{2}'
    THEN split_part(p_horario, ':', 1)::int * 60 + left(split_part(p_horario, ':', 2), 2)::int
  END;
$$;

-- Grava os blocos de 30 min (grade :00/:30) cobertos pelo atendimento
CREATE OR REPLACE FUNCTION public.bloquear_slots_agendamento(p_id uuid, p_data date, p_horario text, p_duracao integer)
RETURNS void
LANGUAGE sql
SET search_path = public
AS $$
  INSERT INTO public.horarios_bloqueados (data, horario, motivo)
  SELECT p_data,
         lpad((t / 60)::text, 2, '0') || ':' || lpad((t % 60)::text, 2, '0'),
         'agendamento:' || p_id
  FROM (SELECT public.horario_em_minutos(p_horario) AS ini) h,
       generate_series((h.ini / 30) * 30, h.ini + GREATEST(COALESCE(NULLIF(p_duracao, 0), 60), 1) - 1, 30) AS t
  WHERE t < 1440
  ON CONFLICT DO NOTHING;
$$;

CREATE OR REPLACE FUNCTION public.manage_blocked_slots()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF TG_OP IN ('UPDATE', 'DELETE') THEN
    DELETE FROM public.horarios_bloqueados WHERE motivo = 'agendamento:' || OLD.id;
  END IF;

  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;

  IF public.agendamento_ocupa_agenda(NEW.status, NEW.servico, NEW.origem) THEN
    PERFORM public.bloquear_slots_agendamento(NEW.id, NEW.data_agendamento, NEW.horario, NEW.duracao_minutos);
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.impedir_horario_duplicado()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_ini integer := public.horario_em_minutos(NEW.horario);
  v_fim integer;
BEGIN
  IF NEW.origem NOT IN ('app', 'whatsapp_bot')
     OR NOT public.agendamento_ocupa_agenda(NEW.status, NEW.servico, NEW.origem)
     OR v_ini IS NULL THEN
    RETURN NEW;
  END IF;
  v_fim := v_ini + COALESCE(NULLIF(NEW.duracao_minutos, 0), 60);

  -- Uma reserva por vez para o mesmo dia: a segunda espera e enxerga a primeira
  PERFORM pg_advisory_xact_lock(hashtext('agenda:' || NEW.data_agendamento::text));

  IF EXISTS (
    SELECT 1 FROM public.agendamentos a
    WHERE a.data_agendamento = NEW.data_agendamento
      AND a.id <> NEW.id
      AND public.agendamento_ocupa_agenda(a.status, a.servico, a.origem)
      AND public.horario_em_minutos(a.horario) < v_fim
      AND public.horario_em_minutos(a.horario) + COALESCE(NULLIF(a.duracao_minutos, 0), 60) > v_ini
  ) OR EXISTS (
    SELECT 1 FROM public.horarios_bloqueados b
    WHERE b.data = NEW.data_agendamento
      AND COALESCE(b.motivo, '') NOT LIKE 'agendamento:%'
      AND public.horario_em_minutos(b.horario) < v_fim
      AND public.horario_em_minutos(b.horario) + 30 > v_ini
  ) THEN
    RAISE EXCEPTION 'Horário não está mais disponível' USING ERRCODE = '23P01';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_impedir_horario_duplicado ON public.agendamentos;
CREATE TRIGGER trg_impedir_horario_duplicado
  BEFORE INSERT ON public.agendamentos
  FOR EACH ROW EXECUTE FUNCTION public.impedir_horario_duplicado();

-- Funções internas: não expor pela API
REVOKE ALL ON FUNCTION public.bloquear_slots_agendamento(uuid, date, text, integer) FROM PUBLIC, anon, authenticated;

-- PIX/cartão expiram em 30 min; boleto pode levar dias e fica de fora
CREATE OR REPLACE FUNCTION public.liberar_reservas_expiradas()
RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  UPDATE public.agendamentos
  SET status = 'cancelado'
  WHERE status = 'aguardando_pagamento'
    AND COALESCE(forma_pagamento, '') <> 'boleto'
    AND created_at < now() - interval '35 minutes';
$$;
REVOKE ALL ON FUNCTION public.liberar_reservas_expiradas() FROM PUBLIC, anon, authenticated;

-- cron.schedule com o mesmo nome substitui o anterior
SELECT cron.schedule('liberar-reservas-expiradas', '*/10 * * * *', 'SELECT public.liberar_reservas_expiradas()');

-- Limpeza única: refaz só os bloqueios gerados por agendamentos
DELETE FROM public.horarios_bloqueados
WHERE data >= CURRENT_DATE AND motivo LIKE 'agendamento:%';

SELECT public.bloquear_slots_agendamento(id, data_agendamento, horario, duracao_minutos)
FROM public.agendamentos
WHERE data_agendamento >= CURRENT_DATE
  AND public.agendamento_ocupa_agenda(status, servico, origem)
ORDER BY created_at;
