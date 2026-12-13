-- Автоодобрение словаря накладных (mon_invoice_aliases).
-- Проект: imag_monitoring. Запуск: SQL Editor → вставить целиком → Run.
-- Идемпотентен, повторный запуск безопасен.
--
-- Касса присылает пару «как поставщик пишет товар → штрихкод», когда кассир
-- отсканировал коробку при проверке накладной от ИИ. Раньше каждую пару
-- одобрял вендор руками. Теперь (владелец, 13.12.2026): если два разных
-- магазина независимо привязали одно написание к одному штрихкоду, пара
-- одобряется сама и уходит во все кассы (mon_invoice_alias_pull).
--
-- Не одобряем сами, если:
--   • штрихкод внутренний («2…») — у каждого магазина свой товар под ним;
--   • 14 цифр (ITF-14) — чаще код коробки, а не штуки: по нему касса товар
--     на продаже не найдёт;
--   • это написание у кого-то привязано к ДРУГОМУ коду — спорный случай,
--     решает вендор;
--   • вендор уже отклонял эту пару — решение человека не перебиваем.
-- Ответ одного магазина по-прежнему ждёт вендора, с уже подставленным кодом.

create or replace function public.mon_invoice_alias_autoapprove()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  venues int;
  conflicts int;
  rejected int;
begin
  if new.barcode is null or new.barcode = '' or new.barcode like '2%' or length(new.barcode) = 14 then
    return null;
  end if;
  select count(distinct venue_id) into venues
    from mon_invoice_aliases
   where raw_name_norm = new.raw_name_norm and barcode = new.barcode
     and status in ('pending', 'approved');
  if venues < 2 then
    return null;
  end if;
  select count(*) into conflicts
    from mon_invoice_aliases
   where raw_name_norm = new.raw_name_norm
     and coalesce(barcode, '') <> '' and barcode <> new.barcode
     and status in ('pending', 'approved');
  select count(*) into rejected
    from mon_invoice_aliases
   where raw_name_norm = new.raw_name_norm and barcode = new.barcode
     and status = 'rejected';
  if conflicts = 0 and rejected = 0 then
    update mon_invoice_aliases
       set status = 'approved', updated_at = now()
     where raw_name_norm = new.raw_name_norm and barcode = new.barcode
       and status = 'pending';
  end if;
  return null;
end;
$$;

-- Срабатывает, когда у заявки появился или сменился код. Одобренные строки
-- (status <> 'pending') триггер не будят — своё же update его не зациклит.
drop trigger if exists trg_mon_invoice_alias_autoapprove on public.mon_invoice_aliases;
create trigger trg_mon_invoice_alias_autoapprove
  after insert or update of barcode on public.mon_invoice_aliases
  for each row
  when (new.status = 'pending' and new.barcode is not null and new.barcode <> '')
  execute function public.mon_invoice_alias_autoapprove();
