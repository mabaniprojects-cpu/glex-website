/**
 * Adds the wording for the profit margin on the pricing panel.
 *
 * Every one of these strings is INTERNAL. The margin is never printed on a
 * quotation and never reaches the client dashboard — it is folded into the
 * unit price — so none of this belongs in `quotationDocument`, which is the
 * namespace the PDF reads.
 *
 *   node scripts/add-margin-messages.mjs
 */

import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'

const DIR = path.resolve(process.cwd(), 'messages')

const PRICING = {
  en: {
    costPrice: 'Cost',
    sellingPrice: 'Sell',
    marginRate: 'Profit margin (%)',
    marginRateHint: 'Added to each cost price. Never shown on the quotation.',
    costSubtotal: 'Goods at cost',
    marginLine: 'Margin {rate}%',
  },
  ar: {
    costPrice: 'التكلفة',
    sellingPrice: 'البيع',
    marginRate: 'هامش الربح (%)',
    marginRateHint: 'يُضاف إلى سعر التكلفة لكل بند. لا يظهر في عرض السعر إطلاقًا.',
    costSubtotal: 'البضاعة بسعر التكلفة',
    marginLine: 'هامش الربح {rate}%',
  },
  de: {
    costPrice: 'Einkauf',
    sellingPrice: 'Verkauf',
    marginRate: 'Gewinnmarge (%)',
    marginRateHint: 'Wird auf jeden Einkaufspreis aufgeschlagen. Erscheint nie im Angebot.',
    costSubtotal: 'Ware zum Einkaufspreis',
    marginLine: 'Marge {rate}%',
  },
  fr: {
    costPrice: 'Coût',
    sellingPrice: 'Vente',
    marginRate: 'Marge bénéficiaire (%)',
    marginRateHint: "Ajoutée à chaque prix de revient. N'apparaît jamais sur le devis.",
    costSubtotal: 'Marchandises au prix de revient',
    marginLine: 'Marge {rate} %',
  },
  'zh-CN': {
    costPrice: '成本',
    sellingPrice: '售价',
    marginRate: '利润率（%）',
    marginRateHint: '加在每项成本价之上。绝不显示在报价单上。',
    costSubtotal: '货品成本小计',
    marginLine: '利润 {rate}%',
  },
}

const expected = Object.keys(PRICING.en).sort().join(',')
for (const [locale, additions] of Object.entries(PRICING)) {
  if (Object.keys(additions).sort().join(',') !== expected) {
    throw new Error(locale + ': key set differs from English')
  }
}

for (const [locale, additions] of Object.entries(PRICING)) {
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
  console.log(locale.padEnd(6) + ' added ' + added)
}
