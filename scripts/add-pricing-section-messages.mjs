/**
 * Adds the wording for the pricing section — its own place in the admin, with
 * a queue of what is waiting to be quoted.
 *
 * Pricing was a panel in the margin of a single RFQ, so the only strings it
 * needed were the ones on the form. A section needs a name, a queue with two
 * views, and the two links that join it to the request it prices.
 *
 * As with the rest of the offer wording, the non-English text is worth a
 * native check before the first offer goes out.
 *
 *   node scripts/add-pricing-section-messages.mjs
 */

import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'

const DIR = path.resolve(process.cwd(), 'messages')

const NAV = {
  en: 'Pricing',
  ar: 'التسعير',
  de: 'Preisgestaltung',
  fr: 'Tarification',
  'zh-CN': '报价',
}

const PRICING = {
  en: {
    queueIntro:
      'Requests waiting for a price, and the offers already sent. Nothing here reaches the client until an offer is issued.',
    queueAwaiting: 'Awaiting a price',
    queueIssued: 'Offer sent',
    queueEmpty: 'Nothing is waiting to be priced.',
    openPricing: 'Price this request',
    openRequest: 'Open the full request',
  },
  ar: {
    queueIntro:
      'الطلبات التي تنتظر التسعير، والعروض التي أُرسلت بالفعل. لا شيء هنا يصل إلى العميل قبل إصدار العرض.',
    queueAwaiting: 'بانتظار التسعير',
    queueIssued: 'تم إرسال العرض',
    queueEmpty: 'لا توجد طلبات بانتظار التسعير.',
    openPricing: 'تسعير هذا الطلب',
    openRequest: 'فتح الطلب كاملاً',
  },
  de: {
    queueIntro:
      'Anfragen, die auf einen Preis warten, und bereits versandte Angebote. Nichts davon erreicht den Kunden, bevor ein Angebot ausgestellt wird.',
    queueAwaiting: 'Wartet auf Preis',
    queueIssued: 'Angebot versandt',
    queueEmpty: 'Es wartet keine Anfrage auf einen Preis.',
    openPricing: 'Diese Anfrage bepreisen',
    openRequest: 'Vollständige Anfrage öffnen',
  },
  fr: {
    queueIntro:
      "Demandes en attente de prix, et offres déjà envoyées. Rien ici ne parvient au client avant l'émission d'une offre.",
    queueAwaiting: 'En attente de prix',
    queueIssued: 'Offre envoyée',
    queueEmpty: 'Aucune demande en attente de prix.',
    openPricing: 'Chiffrer cette demande',
    openRequest: 'Ouvrir la demande complète',
  },
  'zh-CN': {
    queueIntro: '等待报价的询价，以及已发出的报价单。在正式发出报价前，此处内容不会传达给客户。',
    queueAwaiting: '等待报价',
    queueIssued: '报价已发出',
    queueEmpty: '目前没有等待报价的询价。',
    openPricing: '为该询价报价',
    openRequest: '打开完整询价',
  },
}

const expected = Object.keys(PRICING.en).sort().join(',')
for (const [locale, additions] of Object.entries(PRICING)) {
  if (Object.keys(additions).sort().join(',') !== expected) {
    throw new Error(locale + ': key set differs from English')
  }
  if (!NAV[locale]) throw new Error(locale + ': nav label missing')
}

for (const [locale, additions] of Object.entries(PRICING)) {
  const file = path.join(DIR, locale + '.json')
  const data = JSON.parse(await readFile(file, 'utf8'))
  if (!data.pricing) throw new Error(locale + ': pricing namespace missing')
  if (!data.admin?.nav) throw new Error(locale + ': admin.nav namespace missing')

  let added = 0
  for (const [key, value] of Object.entries(additions)) {
    if (data.pricing[key] === undefined) {
      data.pricing[key] = value
      added += 1
    }
  }
  if (data.admin.nav.pricing === undefined) {
    data.admin.nav.pricing = NAV[locale]
    added += 1
  }

  await writeFile(file, JSON.stringify(data, null, 2) + '\n', 'utf8')
  console.log(locale.padEnd(6) + ' added ' + added)
}
