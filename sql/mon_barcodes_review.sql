-- Ревизия общего каталога штрихкодов (mon_barcodes), 13.12.2026.
-- Проект: imag_monitoring. Применено один раз, вручную, по команде владельца.
-- Повторять целиком НЕ нужно: файл — запись того, что сделано, и как откатить.
--
-- Решение владельца: сначала навести порядок, потом всё сомнительное и всё,
-- что тронуто автоматически, — на перепроверку вендору. Карточки при этом
-- ОСТАЮТСЯ одобренными и продолжают уходить на кассы (mon_barcode_lookup
-- смотрит только на status): пометка review — только для панели.

-- 0. Резервная копия всей таблицы до правок. RLS включён без политик —
--    читать её может только service role (панель, SQL Editor).
create table if not exists public.mon_barcodes_bak_20261213 as select * from public.mon_barcodes;
alter table public.mon_barcodes_bak_20261213 enable row level security;
revoke all on public.mon_barcodes_bak_20261213 from anon, authenticated;

-- 1. Пометка «на проверку»: массив причин. Пусто — проверять нечего.
alter table public.mon_barcodes add column if not exists review text[];

-- 2. Безопасные правки без пометки: пробелы, заглавная первая буква
--    (латиница — только если и вторая буква строчная: iPhone не трогаем),
--    «Выпечка» → «Хлеб и выпечка», «Незаданные» → без категории,
--    двухуровневые категории очереди («Алкоголь / Водка») → общие 26.
update public.mon_barcodes set name = regexp_replace(trim(name),'\s+',' ','g') where name <> regexp_replace(trim(name),'\s+',' ','g');
update public.mon_barcodes set name = upper(left(name,1)) || substr(name,2) where name ~ '^[а-яё]' or name ~ '^[a-z][a-z]';
update public.mon_barcodes set category = 'Хлеб и выпечка' where category = 'Выпечка';
update public.mon_barcodes set category = null where category = 'Незаданные';
-- (сведение «X / Y» → общая категория — см. историю коммита; разовая операция)

-- 3. Цена, в которую просканировали штрихкод (Pepsi по 4 870 145 005 552 ₸), — убрана.
update public.mon_barcodes set price = null, review = array_append(coalesce(review,'{}'), 'цена была штрихкодом — убрана')
 where status in ('approved','pending') and price::text = barcode;

-- 4. Пометки на одобренных карточках.
--    внутренний код 2…            — у каждого магазина свой товар под тем же номером
--    название-заглушка            — «Новый продукт», «Товар»
--    код с ошибкой                — не сходится контрольная цифра или странная длина
--    у кода разные названия       — точки завели один код по-разному
--    слишком общее название       — «мыло», «8GB», «7753»
--    категория проставлена автоматически — пустые категории разложены по смыслу названия
--    (см. историю коммита: разложено агентами, «?» оставлено пустым)

-- Откат всего: вернуть таблицу из копии (новые строки после 13.12 сохранятся):
--   update public.mon_barcodes b set name = k.name, category = k.category, price = k.price, review = null
--     from public.mon_barcodes_bak_20261213 k where k.venue_id = b.venue_id and k.barcode = b.barcode;
-- Снять все пометки: update public.mon_barcodes set review = null where review is not null;

-- 5. Категории для карточек без категории (выполнено 13.12.2026): 15 383 разных
--    названия разложены по общим 26 категориям по смыслу (агенты, вручную, без
--    правил по словам); 2 107 непонятных оставлены пустыми. Совпадение — по
--    названию без учёта регистра и лишних пробелов. Одобренным добавлена пометка
--    «категория проставлена автоматически». Итог: без категории осталось 2 643
--    одобренных (было 16 096), с автокатегорией — 13 460.

-- 6. Внутренние коды «2…» скрыты с касс (команда владельца 13.12.2026):
--    status 'hidden' — mon_barcode_lookup и mon_barcodes_known смотрят только
--    approved, так что чужим кассам они не подсказываются. Свой магазин (XUTD)
--    забирает собственные карточки по venue_id без фильтра статуса — у него
--    ничего не меняется. В панели: «скрыты с касс» → «Вернуть на кассы».
--    Список скрытых — public.mon_barcodes_hidden_20261213. Откат:
--      update public.mon_barcodes b set status = 'approved' from public.mon_barcodes_hidden_20261213 h
--       where h.venue_id = b.venue_id and h.barcode = b.barcode and b.status = 'hidden';

-- 7. Всё остальное одобренное — на перепроверку (владелец: «все перепроверить»).
--    Каталог почти целиком — база XUTD, одобренная задним числом одной командой
--    при вводе модерации (monitor-schema.sql, «задним числом одобрить»).
update public.mon_barcodes set review = array['одобрено без проверки'] where status = 'approved' and review is null;
