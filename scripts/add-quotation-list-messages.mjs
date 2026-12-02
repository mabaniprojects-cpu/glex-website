/**
 * Adds the keys the admin quotation list needs to every locale catalogue.
 *
 * Same reason as `add-pricing-messages.mjs`: all five files must gain the same
 * keys together or `verify-locales.mjs` fails the build.
 *
 *   node scripts/add-quotation-list-messages.mjs
 */

import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'

const DIR = path.resolve(process.cwd(), 'messages')

const ADDITIONS = {
  en: {
    download: 'Download PDF',
    version: 'Revision {n}',
    issued: 'Issued',
    noDocument: 'No document attached.',
    noQuotations: 'No offer has been issued yet.',
  },
  ar: {
    download: 'تنزيل PDF',
    version: 'المراجعة {n}',
    issued: 'صدر في',
    noDocument: 'لا يوجد مستند مرفق.',
    noQuotations: 'لم يُصدر أي عرض بعد.',
  },
  de: {
    download: 'PDF herunterladen',
    version: 'Revision {n}',
    issued: 'Ausgestellt',
    noDocument: 'Kein Dokument angehängt.',
    noQuotations: 'Es wurde noch kein Angebot herausgegeben.',
  },
  fr: {
    download: 'Télécharger le PDF',
    version: 'Révision {n}',
    issued: 'Émis',
    noDocument: 'Aucun document joint.',
    noQuotations: "Aucune offre n'a encore été émise.",
  },
  'zh-CN': {
    download: '下载 PDF',
    version: '第 {n} 版',
    issued: '发出于',
    noDocument: '未附带文件。',
    noQuotations: '尚未发出报价。',
  },
}

for (const [locale, additions] of Object.entries(ADDITIONS)) {
  const file = path.join(DIR, locale + '.json')
  const data = JSON.parse(await readFile(file, 'utf8'))

  if (!data.pricing)
    throw new Error(locale + ': pricing namespace missing; run add-pricing-messages first')

  let added = 0
  for (const [key, value] of Object.entries(additions)) {
    if (data.pricing[key] === undefined) {
      data.pricing[key] = value
      added += 1
    }
  }

  await writeFile(file, JSON.stringify(data, null, 2) + '\n', 'utf8')
  console.log(locale + ': added ' + added + ' keys')
}
