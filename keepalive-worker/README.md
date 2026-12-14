# imag-keepalive — автопинг Supabase

Cloudflare Worker с cron-триггером. Раз в сутки (15:47 UTC) делает лёгкий
запрос в оба бесплатных Supabase-проекта, чтобы они не заснули от 7 дней
без активности:

| Проект | Запрос |
|---|---|
| лицензии `uvuzotcilselezjwrpmb` | `GET /rest/v1/licenses?select=id&limit=1` |
| монитор `stdlphhidxzgtrzbcwhx` | `GET /rest/v1/mon_settings?select=key&limit=1` |

Ходит **напрямую**, с публикуемым (anon/publishable) ключом проекта: из-за
RLS ответ пустой (`[]`), но запрос доходит до базы. Раньше воркер дёргал
`/api/keepalive` и `/api/push/check` панели — с 14.12.2026 панель закрыта
Cloudflare Access, и снаружи в неё никто не ходит.

Проверку событий для push (раньше — второе расписание, раз в 15 минут)
воркер больше не делает: её делает `pg_cron` проекта лицензий, вызывая
функцию `push-notify` (`license-server/supabase/schema.sql` репозитория iMag).

## Настройка

Адреса проектов — в `[vars]` `wrangler.toml`. Ключи — секретами воркера
(в код и в `wrangler.toml` не класть):

```bash
cd keepalive-worker
npx wrangler secret put LICENSE_SUPABASE_KEY   # publishable/anon ключ проекта лицензий
npx wrangler secret put MONITOR_SUPABASE_KEY   # publishable/anon ключ проекта монитора
```

Ключ — Supabase → Project Settings → API Keys, «publishable» (`sb_publishable_…`)
или legacy `anon`. **Не** service_role / secret: воркеру не нужно видеть данные.

Те же два ключа — секретами репозитория для дублирующего пинга
`.github/workflows/keepalive.yml` (Settings → Secrets → Actions).

## Выкладка

Workflow «Деплой keepalive-воркера» на push в `main` с правками
`keepalive-worker/**` (или кнопкой Run workflow). Секреты задать **до**
выкладки — иначе первый же пинг ответит 502 «не заданы адрес или ключ».

Важно: выкладывать после того, как в проекте лицензий заработал `pg_cron`
с `push-notify` (порядок — `docs/context.md` репозитория iMag): новый воркер
уже не будит телефон, и до cron уведомления о кончающихся подписках молчали бы.

## Проверка

Открыть `https://imag-keepalive.<subdomain>.workers.dev` — ответ
`{"ok":true,"licenses":{"ok":true,"status":200},"monitor":{"ok":true,"status":200}}`.
Логи — Workers → imag-keepalive → Logs.
