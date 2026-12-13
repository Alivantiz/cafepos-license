-- Обучаемое сопоставление названий товаров со словарём штрихкодов.
-- Проект: imag_monitoring (тот же Supabase, что mon_barcodes).
-- Запуск: Supabase → SQL Editor → вставить целиком → Run. Скрипт идемпотентен,
-- повторный запуск безопасен.
--
-- Схема работы (см. panel/README.md, раздел «Обучаемое сопоставление»):
--   строка накладной / ручной ввод
--     → mon_match_product(q): сперва привязка из словаря накладных
--       (mon_invoice_aliases — то, что вендор уже привязал в панели),
--       иначе топ похожих (pg_trgm).
-- Отдельный словарь mon_aliases и mon_learn_alias были вторым словарём для той
-- же задачи, их так и не подключили; удалены 13.12.2026.

-- Триграммный нечёткий поиск (встроен в Supabase)
create extension if not exists pg_trgm;

-- Нормализация названия: нижний регистр, ё→е, только буквы/цифры,
-- схлопнутые пробелы. «Мол.,3.2% (1л)» и «мол 3 2 1л» становятся ближе.
create or replace function public.mon_norm_name(t text)
returns text
language sql immutable
as $$
  select trim(regexp_replace(replace(lower(coalesce(t, '')), 'ё', 'е'), '[^a-zа-я0-9]+', ' ', 'g'))
$$;

-- Пустой второй словарь и его функция обучения — убраны (см. шапку).
drop function if exists public.mon_learn_alias(text, text, text, text);
drop table if exists public.mon_aliases;

-- Индекс для нечёткого поиска по нормализованному названию карточек
create index if not exists mon_barcodes_name_trgm_idx
  on public.mon_barcodes using gin (public.mon_norm_name(name) gin_trgm_ops);

-- Подбор карточки по «грязному» названию.
-- 1) Привязка из словаря накладных (mon_invoice_aliases): название, которое
--    вендор уже привязал к штрихкоду в панели, — сразу и точно (score=1,
--    match_kind='alias'). Берём только однозначные привязки — то же правило,
--    по которому кассы забирают словарь (mon_invoice_alias_pull).
-- 2) Иначе топ похожих по триграммам (match_kind='fuzzy', score 0..1).
-- Сравнение без пробелов: касса хранит raw_name_norm слитно.
-- Вызов через PostgREST: POST /rest/v1/rpc/mon_match_product {"q":"мол 3.2 1л"}
create or replace function public.mon_match_product(q text, max_results int default 5)
returns table (
  barcode text, name text, category text, price numeric, unit text,
  match_kind text, score real
)
language plpgsql stable
as $$
declare
  nq text := public.mon_norm_name(q);
  nk text := replace(public.mon_norm_name(q), ' ', '');
begin
  if nq = '' then
    return;
  end if;

  -- 1) уже привязанное название из словаря накладных
  return query
    select a.barcode::text, coalesce(b.name, min(a.raw_name))::text, b.category::text, b.price::numeric, b.unit::text,
           'alias'::text, 1.0::real
    from public.mon_invoice_aliases a
    left join public.mon_barcodes b on b.barcode = a.barcode and b.status = 'approved'
    where a.status = 'approved' and coalesce(a.barcode, '') <> ''
      and replace(public.mon_norm_name(a.raw_name), ' ', '') = nk
    group by a.barcode, b.name, b.category, b.price, b.unit
    having (select count(distinct a2.barcode) from public.mon_invoice_aliases a2
            where a2.status = 'approved' and coalesce(a2.barcode, '') <> ''
              and replace(public.mon_norm_name(a2.raw_name), ' ', '') = nk) = 1
    limit 1;
  if found then
    return;
  end if;

  -- 2) нечёткий поиск (порог похожести — стандартный 0.3 у pg_trgm)
  return query
    select t.barcode, t.name, t.category, t.price, t.unit, 'fuzzy'::text, t.score
    from (
      select distinct on (b.barcode)
        b.barcode::text as barcode, b.name::text as name, b.category::text as category,
        b.price::numeric as price, b.unit::text as unit,
        similarity(public.mon_norm_name(b.name), nq) as score
      from public.mon_barcodes b
      where b.status = 'approved'
        and public.mon_norm_name(b.name) % nq
      order by b.barcode, similarity(public.mon_norm_name(b.name), nq) desc
    ) t
    order by t.score desc
    limit greatest(1, least(coalesce(max_results, 5), 20));
end $$;
