-- Quando um agendamento tem data ou horário alterados, limpa o flag em
-- lembretes_enviados para que o cron send-lembretes volte a enviar o
-- lembrete automático antes da nova data/horário.

CREATE OR REPLACE FUNCTION public.reset_lembrete_on_reschedule()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.data_agendamento IS DISTINCT FROM OLD.data_agendamento
     OR NEW.horario IS DISTINCT FROM OLD.horario THEN
    DELETE FROM public.lembretes_enviados
    WHERE agendamento_id = NEW.id;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_reset_lembrete_on_reschedule ON public.agendamentos;
CREATE TRIGGER trg_reset_lembrete_on_reschedule
  AFTER UPDATE OF data_agendamento, horario
  ON public.agendamentos
  FOR EACH ROW
  EXECUTE FUNCTION public.reset_lembrete_on_reschedule();
