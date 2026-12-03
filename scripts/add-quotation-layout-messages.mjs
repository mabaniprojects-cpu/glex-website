/**
 * Adds the fields the UN Layout Key expects on a trade document.
 *
 * The quotation already carried the goods, the money and the terms. These are
 * the structural boxes an international commercial document is expected to
 * have as well: named seller and buyer blocks, the currency stated once and
 * plainly, a commodity code per line, the amount repeated in words, a place
 * and date of issue with a signature area, and page numbering that says how
 * many pages there are.
 *
 * As with the rest of `quotationDocument`, these are printed on a document a
 * client reads, so the non-English wording is worth a native check.
 *
 *   node scripts/add-quotation-layout-messages.mjs
 */

import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'

const DIR = path.resolve(process.cwd(), 'messages')

const ADDITIONS = {
  en: {
    seller: 'SELLER',
    buyer: 'BUYER',
    destination: 'DESTINATION',
    currencyLabel: 'CURRENCY',
    colItem: '#',
    commodityCode: 'HS {code}',
    amountInWords: 'AMOUNT IN WORDS',
    amountInWordsWhole: '{currency} {words} only',
    amountInWordsFraction: '{currency} {words} and {fraction}/100 only',
    placeOfIssue: 'PLACE AND DATE OF ISSUE',
    issuePlace: 'Jeddah, Kingdom of Saudi Arabia',
    signatureFor: 'For and on behalf of the seller',
    signatureAccepted: 'Accepted by the buyer',
    signatureName: 'Name and title',
    signatureSign: 'Signature and stamp',
    signatureDate: 'Date',
    notATaxInvoice:
      'This document is a quotation issued for commercial purposes. It is not a tax invoice.',
    page: 'Page {n} of {total}',
  },
  ar: {
    seller: 'البائع',
    buyer: 'المشتري',
    destination: 'جهة الوصول',
    currencyLabel: 'العملة',
    colItem: '#',
    commodityCode: 'النظام المنسق {code}',
    amountInWords: 'المبلغ كتابةً',
    amountInWordsWhole: '{currency} {words} فقط لا غير',
    amountInWordsFraction: '{currency} {words} و{fraction}/100 فقط لا غير',
    placeOfIssue: 'مكان وتاريخ الإصدار',
    issuePlace: 'جدة، المملكة العربية السعودية',
    signatureFor: 'عن البائع',
    signatureAccepted: 'قبول المشتري',
    signatureName: 'الاسم والصفة',
    signatureSign: 'التوقيع والختم',
    signatureDate: 'التاريخ',
    notATaxInvoice: 'هذا المستند عرض سعر صادر لأغراض تجارية، وهو ليس فاتورة ضريبية.',
    page: 'صفحة {n} من {total}',
  },
  de: {
    seller: 'VERKÄUFER',
    buyer: 'KÄUFER',
    destination: 'BESTIMMUNGSORT',
    currencyLabel: 'WÄHRUNG',
    colItem: '#',
    commodityCode: 'HS {code}',
    amountInWords: 'BETRAG IN WORTEN',
    amountInWordsWhole: '{currency} {words}',
    amountInWordsFraction: '{currency} {words} und {fraction}/100',
    placeOfIssue: 'AUSSTELLUNGSORT UND -DATUM',
    issuePlace: 'Dschidda, Königreich Saudi-Arabien',
    signatureFor: 'Für den Verkäufer',
    signatureAccepted: 'Vom Käufer angenommen',
    signatureName: 'Name und Funktion',
    signatureSign: 'Unterschrift und Stempel',
    signatureDate: 'Datum',
    notATaxInvoice:
      'Dieses Dokument ist ein Angebot zu kaufmännischen Zwecken. Es ist keine Steuerrechnung.',
    page: 'Seite {n} von {total}',
  },
  fr: {
    seller: 'VENDEUR',
    buyer: 'ACHETEUR',
    destination: 'DESTINATION',
    currencyLabel: 'DEVISE',
    colItem: '#',
    commodityCode: 'SH {code}',
    amountInWords: 'MONTANT EN LETTRES',
    amountInWordsWhole: '{currency} {words}',
    amountInWordsFraction: '{currency} {words} et {fraction}/100',
    placeOfIssue: "LIEU ET DATE D'ÉMISSION",
    issuePlace: "Djeddah, Royaume d'Arabie saoudite",
    signatureFor: 'Pour le vendeur',
    signatureAccepted: "Accepté par l'acheteur",
    signatureName: 'Nom et fonction',
    signatureSign: 'Signature et cachet',
    signatureDate: 'Date',
    notATaxInvoice:
      "Ce document est un devis émis à des fins commerciales. Il ne constitue pas une facture fiscale.",
    page: 'Page {n} sur {total}',
  },
  'zh-CN': {
    seller: '卖方',
    buyer: '买方',
    destination: '目的地',
    currencyLabel: '币种',
    colItem: '#',
    commodityCode: 'HS {code}',
    amountInWords: '金额大写',
    amountInWordsWhole: '{currency} {words} 整',
    amountInWordsFraction: '{currency} {words} {fraction}/100',
    placeOfIssue: '签发地与签发日期',
    issuePlace: '沙特阿拉伯王国吉达',
    signatureFor: '卖方代表',
    signatureAccepted: '买方确认',
    signatureName: '姓名及职务',
    signatureSign: '签字及盖章',
    signatureDate: '日期',
    notATaxInvoice: '本文件为商业用途的报价单，并非税务发票。',
    page: '第 {n} 页，共 {total} 页',
  },
}

const expected = Object.keys(ADDITIONS.en).sort().join(',')
for (const [locale, additions] of Object.entries(ADDITIONS)) {
  if (Object.keys(additions).sort().join(',') !== expected) {
    throw new Error(locale + ': key set differs from English')
  }
}

for (const [locale, additions] of Object.entries(ADDITIONS)) {
  const file = path.join(DIR, locale + '.json')
  const data = JSON.parse(await readFile(file, 'utf8'))
  if (!data.quotationDocument) throw new Error(locale + ': quotationDocument namespace missing')

  let added = 0
  for (const [key, value] of Object.entries(additions)) {
    if (data.quotationDocument[key] === undefined) {
      data.quotationDocument[key] = value
      added += 1
    }
  }

  await writeFile(file, JSON.stringify(data, null, 2) + '\n', 'utf8')
  console.log(locale + ': added ' + added + ', total ' + Object.keys(data.quotationDocument).length)
}
