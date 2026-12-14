// Автопинг Supabase-проектов (лицензии + монитор) — напрямую, без панели.
//
// Бесплатный проект Supabase засыпает после 7 дней без запросов. Раньше
// воркер дёргал /api/keepalive панели, а та уже ходила в оба проекта; с
// 14.12.2026 панель закрыта Cloudflare Access, и воркер ходит в Supabase сам:
// публичный REST с публикуемым (anon/publishable) ключом, одна строка из
// таблицы, которую этот ключ всё равно не видит (RLS) — ответ пустой, но
// запрос до базы доходит, и проект считается живым.
//
// Ключи — в секретах воркера (LICENSE_SUPABASE_KEY, MONITOR_SUPABASE_KEY),
// не в коде: публикуемые, но пусть меняются без коммита. Адреса — в [vars]
// wrangler.toml.
//
// Проверку событий для push (бывший вызов /api/push/check раз в 15 минут)
// воркер больше не делает: её делает pg_cron в проекте лицензий, вызывая
// функцию push-notify (license-server/supabase/schema.sql репо кассы).

// Лёгкий запрос в каждый проект: таблица, которая там точно есть.
const PROJECTS = [
  { name: 'licenses', url: (env) => env.LICENSE_SUPABASE_URL, key: (env) => env.LICENSE_SUPABASE_KEY, path: '/rest/v1/licenses?select=id&limit=1' },
  { name: 'monitor', url: (env) => env.MONITOR_SUPABASE_URL, key: (env) => env.MONITOR_SUPABASE_KEY, path: '/rest/v1/mon_settings?select=key&limit=1' },
]

async function pingOne(p, env) {
  const url = String(p.url(env) || '').trim().replace(/\/$/, '')
  const key = String(p.key(env) || '').trim()
  if (!url || !key) return { ok: false, error: 'не заданы адрес или ключ' }
  try {
    const r = await fetch(url + p.path, { headers: { apikey: key }, signal: AbortSignal.timeout(15_000) })
    await r.body?.cancel()
    return { ok: r.ok, status: r.status }
  } catch (e) {
    return { ok: false, error: String(e) }
  }
}

async function ping(env) {
  const res = {}
  for (const p of PROJECTS) res[p.name] = await pingOne(p, env)
  const ok = PROJECTS.every(p => res[p.name].ok)
  // console.log виден в дашборде: Workers → imag-keepalive → Logs
  console.log('keepalive', ok, JSON.stringify(res))
  return { ok, ...res }
}

export default {
  // Срабатывает по cron из wrangler.toml — раз в сутки достаточно: сон
  // наступает через семь дней тишины.
  async scheduled(event, env, ctx) {
    ctx.waitUntil(ping(env))
  },
  // Ручная проверка: открыть https://imag-keepalive.<subdomain>.workers.dev
  async fetch(request, env) {
    const r = await ping(env)
    return new Response(JSON.stringify(r), {
      status: r.ok ? 200 : 502,
      headers: { 'Content-Type': 'application/json' }
    })
  }
}
