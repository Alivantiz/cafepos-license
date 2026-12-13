-- Перепроверка каталога по категориям (панель, «Каталог» → «на проверке»).
-- Проект: imag_monitoring. Идемпотентен. Вызывает только панель (service role).
--
-- 31 тысячу помеченных карточек листать по 200 — недели. Группами по категории
-- вендор просматривает «Табачные изделия» целиком и снимает пометку одной
-- кнопкой. Снимается только та причина, которую смотрели: у карточки с
-- «категория проставлена автоматически» и «название-заглушка» проверка
-- категории не должна гасить вопрос про название.

-- p_reason: 'any' — любая пометка, 'hidden' — скрытые с касс, иначе одна причина.
create or replace function public.mon_review_categories(p_reason text)
returns table(category text, cnt bigint)
language sql stable security invoker set search_path to 'public'
as $$
  select coalesce(nullif(btrim(b.category), ''), '') as category, count(*) as cnt
    from mon_barcodes b
   where b.status = case when p_reason = 'hidden' then 'hidden' else 'approved' end
     and (p_reason = 'hidden'
          or (p_reason = 'any' and b.review is not null)
          or b.review @> array[p_reason])
   group by 1
   order by 2 desc
$$;

-- Снять пометку: у выбранных штрихкодов ИЛИ у всей категории ('' — без категории).
-- Без того и другого не делает ничего: «снять со всего каталога» кнопкой не нужно.
create or replace function public.mon_review_ok(p_reason text, p_barcodes text[] default null, p_category text default null)
returns integer
language plpgsql security invoker set search_path to 'public'
as $$
declare n integer;
begin
  if p_barcodes is null and p_category is null then
    return 0;
  end if;
  update mon_barcodes b
     set review = case when p_reason = 'any' then null
                       else nullif(array_remove(b.review, p_reason), '{}') end
   where b.status = 'approved' and b.review is not null
     and (p_reason = 'any' or b.review @> array[p_reason])
     and (p_barcodes is null or b.barcode = any(p_barcodes))
     and (p_category is null or coalesce(nullif(btrim(b.category), ''), '') = p_category);
  get diagnostics n = row_count;
  return n;
end;
$$;

revoke execute on function public.mon_review_categories(text) from public, anon, authenticated;
revoke execute on function public.mon_review_ok(text, text[], text) from public, anon, authenticated;
grant execute on function public.mon_review_categories(text) to service_role;
grant execute on function public.mon_review_ok(text, text[], text) to service_role;
