// Похожи ли два названия товара: написание из накладной и название в
// справочнике под предложенным кодом. «Рис девзира 1кг фас» → «Хлеб
// Бородинский» раньше выглядело так же, как совпадение, а ошибка в словаре
// разъезжается по всем магазинам.
//
// Грубо и намеренно просто: кириллица и латиница сводятся к одному скелету
// («Кока-кола» = «Coca-Cola»), слова сравниваются по началу (окончания
// падежей не мешают), цифры — целиком. Совпало хотя бы одно слово из букв —
// похоже. Вес, объём и цифры одни не в счёт: «1 л» есть у половины напитков.
//
// Без импортов — чтобы проверяться в node panel/test.js.

const CYR = {
  а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'e', ж: 'zh', з: 'z', и: 'i', й: 'i',
  к: 'k', л: 'l', м: 'm', н: 'n', о: 'o', п: 'p', р: 'r', с: 's', т: 't', у: 'u', ф: 'f',
  х: 'h', ц: 'ts', ч: 'ch', ш: 'sh', щ: 'sh', ъ: '', ы: 'i', ь: '', э: 'e', ю: 'iu', я: 'ia',
  // казахские буквы — к ближайшим русским
  ә: 'a', ғ: 'g', қ: 'k', ң: 'n', ө: 'o', ұ: 'u', ү: 'u', һ: 'h', і: 'i',
}

/** Слова названия в общем «латинском скелете». */
export function nameWords(s) {
  const lat = String(s || '').toLowerCase()
    .replace(/[а-яёәғқңөұүһі]/g, ch => CYR[ch] ?? ch)
    // Латиница — к тому же звучанию, что и транслит: Coca → koka, Whiskas → viskas.
    .replace(/ph/g, 'f').replace(/ck/g, 'k').replace(/wh/g, 'v').replace(/c/g, 'k').replace(/w/g, 'v').replace(/x/g, 'ks')
    .replace(/q/g, 'k').replace(/y/g, 'i').replace(/j/g, 'i')
  // «1кг» → «1 кг»: цифры отдельно от букв
  return lat.split(/[^a-z0-9]+|(?<=\d)(?=[a-z])|(?<=[a-z])(?=\d)/).filter(Boolean)
}

const UNITS = new Set(['ml', 'kg', 'gr', 'sht', 'shtuk', 'litr', 'fas', 'pet', 'blok', 'upak'])
const stem = (w) => (w.length > 5 ? w.slice(0, 5) : w)

/**
 * true — названия похожи, false — не похожи, null — сравнивать нечего
 * (нет названия в справочнике или в нём одни цифры).
 */
export function nameMatch(a, b) {
  const pick = (s) => new Set(nameWords(s).filter(w => /[a-z]/.test(w) && w.length >= 3 && !UNITS.has(w)).map(stem))
  const x = pick(a), y = pick(b)
  if (!x.size || !y.size) return null
  for (const w of x) if (y.has(w)) return true
  return false
}
