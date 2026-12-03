/**
 * Adds the two keys the document-language selector needs.
 *
 * Same reason as the other catalogue scripts: all five files must gain the
 * same keys together or `verify-locales.mjs` fails the build.
 *
 *   node scripts/add-document-language-messages.mjs
 */

import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'

const DIR = path.resolve(process.cwd(), 'messages')

const ADDITIONS = {
  en: {
    documentLanguage: 'Document language',
    documentLanguageHint: 'The language the PDF sent to the client is written in.',
  },
  ar: {
    documentLanguage: 'لغة المستند',
    documentLanguageHint: 'اللغة التي يُكتب بها ملف PDF المُرسل إلى العميل.',
  },
  de: {
    documentLanguage: 'Dokumentsprache',
    documentLanguageHint: 'Die Sprache, in der das PDF für den Kunden erstellt wird.',
  },
  fr: {
    documentLanguage: 'Langue du document',
    documentLanguageHint: 'La langue du PDF envoyé au client.',
  },
  'zh-CN': {
    documentLanguage: '文件语言',
    documentLanguageHint: '发送给客户的 PDF 所使用的语言。',
  },
}

for (const [locale, additions] of Object.entries(ADDITIONS)) {
  const file = path.join(DIR, locale + '.json')
  const data = JSON.parse(await readFile(file, 'utf8'))
  if (!data.pricing) throw new Error(locale + ': pricing namespace missing')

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
