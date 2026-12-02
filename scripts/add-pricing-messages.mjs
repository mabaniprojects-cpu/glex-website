/**
 * Adds the `pricing` namespace to every locale catalogue.
 *
 * One-shot: `scripts/verify-locales.mjs` fails the build when the key sets
 * diverge, so all five have to gain the same keys in the same commit. Written
 * as a script rather than five hand edits because that is the mistake it
 * prevents.
 *
 *   node scripts/add-pricing-messages.mjs
 */

import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'

const DIR = path.resolve(process.cwd(), 'messages')

const PRICING = {
  en: {
    title: 'Price the quotation',
    description:
      'Enter a unit price for each line. Nothing here reaches the client until you issue the offer below.',
    noItems: 'This request has no line items to price.',
    pricedCount: '{priced} of {total} lines priced',
    unitPrice: 'Unit price',
    unitPriceFor: 'Unit price for {item}',
    lineTotal: 'Line total',
    currency: 'Currency',
    freight: 'Freight',
    insurance: 'Insurance',
    otherCharges: 'Other charges',
    otherChargesLabel: 'Other charges — description',
    vatRate: 'VAT rate (%)',
    vatZeroRated: 'Zero-rated: goods leaving the Kingdom.',
    vatDomestic: 'Charged: use 15% for a buyer inside Saudi Arabia.',
    vatZeroRatedLine: 'VAT — export, zero-rated (0%)',
    vatLine: 'VAT ({rate}%)',
    incotermUnset: 'Not set',
    incotermPlace: 'Named place',
    leadTimeDays: 'Lead time (days)',
    paymentTerms: 'Payment terms',
    goodsSubtotal: 'Goods subtotal',
    total: 'Total · {currency}',
    save: 'Save prices',
    saved: 'Prices saved. They stay inside GLEX until you issue the offer.',
    readyToIssue: 'Every line is priced. The offer below will carry these figures.',
    incompleteHint: 'Price every line for the offer to carry these figures.',
    documentGenerated: 'GLEX will build the quotation document from these figures.',
    regenerate: 'Rebuild document',
    regenerated: 'Document rebuilt.',
  },

  ar: {
    title: 'تسعير عرض السعر',
    description: 'أدخل سعر الوحدة لكل بند. لا شيء هنا يصل إلى العميل حتى تُصدر العرض أدناه.',
    noItems: 'لا توجد بنود في هذا الطلب لتسعيرها.',
    pricedCount: 'تم تسعير {priced} من {total} بنود',
    unitPrice: 'سعر الوحدة',
    unitPriceFor: 'سعر الوحدة لـ {item}',
    lineTotal: 'إجمالي البند',
    currency: 'العملة',
    freight: 'الشحن',
    insurance: 'التأمين',
    otherCharges: 'رسوم أخرى',
    otherChargesLabel: 'وصف الرسوم الأخرى',
    vatRate: 'نسبة ضريبة القيمة المضافة (%)',
    vatZeroRated: 'خاضعة لنسبة صفر: بضائع مُصدَّرة خارج المملكة.',
    vatDomestic: 'مستحقة: استخدم 15% للمشتري داخل المملكة.',
    vatZeroRatedLine: 'ضريبة القيمة المضافة — تصدير، نسبة صفر (0%)',
    vatLine: 'ضريبة القيمة المضافة ({rate}%)',
    incotermUnset: 'غير محدد',
    incotermPlace: 'المكان المسمى',
    leadTimeDays: 'مدة التوريد (أيام)',
    paymentTerms: 'شروط الدفع',
    goodsSubtotal: 'إجمالي البضاعة',
    total: 'الإجمالي · {currency}',
    save: 'حفظ الأسعار',
    saved: 'تم حفظ الأسعار. تبقى داخل GLEX حتى تُصدر العرض.',
    readyToIssue: 'تم تسعير جميع البنود. سيحمل العرض أدناه هذه الأرقام.',
    incompleteHint: 'سعِّر كل بند ليحمل العرض هذه الأرقام.',
    documentGenerated: 'ستُنشئ GLEX مستند عرض السعر من هذه الأرقام.',
    regenerate: 'إعادة إنشاء المستند',
    regenerated: 'تم إعادة إنشاء المستند.',
  },

  de: {
    title: 'Angebot kalkulieren',
    description:
      'Geben Sie für jede Position einen Einzelpreis ein. Nichts davon erreicht den Kunden, bis Sie das Angebot unten herausgeben.',
    noItems: 'Diese Anfrage enthält keine Positionen zum Kalkulieren.',
    pricedCount: '{priced} von {total} Positionen kalkuliert',
    unitPrice: 'Einzelpreis',
    unitPriceFor: 'Einzelpreis für {item}',
    lineTotal: 'Positionssumme',
    currency: 'Währung',
    freight: 'Fracht',
    insurance: 'Versicherung',
    otherCharges: 'Sonstige Kosten',
    otherChargesLabel: 'Sonstige Kosten — Beschreibung',
    vatRate: 'USt.-Satz (%)',
    vatZeroRated: 'Nullsatz: Ware verlässt das Königreich.',
    vatDomestic: 'Steuerpflichtig: 15 % für Käufer innerhalb Saudi-Arabiens.',
    vatZeroRatedLine: 'USt. — Ausfuhr, Nullsatz (0 %)',
    vatLine: 'USt. ({rate} %)',
    incotermUnset: 'Nicht festgelegt',
    incotermPlace: 'Benannter Ort',
    leadTimeDays: 'Lieferzeit (Tage)',
    paymentTerms: 'Zahlungsbedingungen',
    goodsSubtotal: 'Zwischensumme Ware',
    total: 'Gesamt · {currency}',
    save: 'Preise speichern',
    saved: 'Preise gespeichert. Sie bleiben intern, bis Sie das Angebot herausgeben.',
    readyToIssue: 'Alle Positionen sind kalkuliert. Das Angebot unten übernimmt diese Zahlen.',
    incompleteHint: 'Kalkulieren Sie jede Position, damit das Angebot diese Zahlen übernimmt.',
    documentGenerated: 'GLEX erzeugt das Angebotsdokument aus diesen Zahlen.',
    regenerate: 'Dokument neu erzeugen',
    regenerated: 'Dokument neu erzeugt.',
  },

  fr: {
    title: 'Chiffrer le devis',
    description:
      "Saisissez un prix unitaire pour chaque ligne. Rien ici n'atteint le client tant que vous n'avez pas émis l'offre ci-dessous.",
    noItems: 'Cette demande ne comporte aucune ligne à chiffrer.',
    pricedCount: '{priced} ligne(s) chiffrée(s) sur {total}',
    unitPrice: 'Prix unitaire',
    unitPriceFor: 'Prix unitaire pour {item}',
    lineTotal: 'Total de la ligne',
    currency: 'Devise',
    freight: 'Fret',
    insurance: 'Assurance',
    otherCharges: 'Autres frais',
    otherChargesLabel: 'Autres frais — description',
    vatRate: 'Taux de TVA (%)',
    vatZeroRated: 'Taux zéro : marchandises quittant le Royaume.',
    vatDomestic: 'Exigible : 15 % pour un acheteur en Arabie saoudite.',
    vatZeroRatedLine: 'TVA — exportation, taux zéro (0 %)',
    vatLine: 'TVA ({rate} %)',
    incotermUnset: 'Non défini',
    incotermPlace: 'Lieu convenu',
    leadTimeDays: 'Délai (jours)',
    paymentTerms: 'Conditions de paiement',
    goodsSubtotal: 'Sous-total marchandises',
    total: 'Total · {currency}',
    save: 'Enregistrer les prix',
    saved: "Prix enregistrés. Ils restent internes jusqu'à l'émission de l'offre.",
    readyToIssue: "Toutes les lignes sont chiffrées. L'offre ci-dessous reprendra ces montants.",
    incompleteHint: "Chiffrez chaque ligne pour que l'offre reprenne ces montants.",
    documentGenerated: 'GLEX générera le devis à partir de ces montants.',
    regenerate: 'Regénérer le document',
    regenerated: 'Document regénéré.',
  },

  'zh-CN': {
    title: '核算报价',
    description: '为每一行填写单价。在您发出下方报价之前，这里的内容不会传给客户。',
    noItems: '此询价没有可核算的明细行。',
    pricedCount: '已核算 {total} 行中的 {priced} 行',
    unitPrice: '单价',
    unitPriceFor: '{item} 的单价',
    lineTotal: '行小计',
    currency: '币种',
    freight: '运费',
    insurance: '保险费',
    otherCharges: '其他费用',
    otherChargesLabel: '其他费用说明',
    vatRate: '增值税率（%）',
    vatZeroRated: '零税率：货物离开沙特境内。',
    vatDomestic: '应税：沙特境内买家适用 15%。',
    vatZeroRatedLine: '增值税 — 出口，零税率（0%）',
    vatLine: '增值税（{rate}%）',
    incotermUnset: '未设置',
    incotermPlace: '指定地点',
    leadTimeDays: '交货周期（天）',
    paymentTerms: '付款条件',
    goodsSubtotal: '货物小计',
    total: '总计 · {currency}',
    save: '保存价格',
    saved: '价格已保存。在发出报价之前仅限 GLEX 内部可见。',
    readyToIssue: '所有明细行均已核算。下方报价将采用这些数字。',
    incompleteHint: '请为每一行填写价格，报价才会采用这些数字。',
    documentGenerated: 'GLEX 将根据这些数字生成报价文件。',
    regenerate: '重新生成文件',
    regenerated: '文件已重新生成。',
  },
}

for (const [locale, namespace] of Object.entries(PRICING)) {
  const file = path.join(DIR, locale + '.json')
  const raw = await readFile(file, 'utf8')
  const data = JSON.parse(raw)

  if (data.pricing) {
    console.log(locale + ': pricing already present, leaving it alone')
    continue
  }

  /**
   * Inserted after `incoterms`, which is where a reader would look for it.
   * JSON key order carries no meaning to next-intl, but it does to the person
   * reading the diff.
   */
  const rebuilt = {}
  for (const [key, value] of Object.entries(data)) {
    rebuilt[key] = value
    if (key === 'incoterms') rebuilt.pricing = namespace
  }
  if (!rebuilt.pricing) rebuilt.pricing = namespace

  await writeFile(file, JSON.stringify(rebuilt, null, 2) + '\n', 'utf8')
  console.log(locale + ': added ' + Object.keys(namespace).length + ' keys')
}
