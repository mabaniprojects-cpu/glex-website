/**
 * Adds the wording for raising a quotation with no request behind it.
 *
 * Most offers answer an RFQ from the website. A client who telephones still
 * needs one, and sales should not have to fill in the public form on their
 * behalf first. These are the strings on that form.
 *
 * As with the rest of the offer wording, the non-English text is worth a
 * native check before the first offer goes out.
 *
 *   node scripts/add-direct-quotation-messages.mjs
 */

import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'

const DIR = path.resolve(process.cwd(), 'messages')

const PRICING = {
  en: {
    newQuotation: 'New quotation',
    newQuotationIntro:
      'For a client who did not send a request through the website — a call, an email, a meeting. Record what they asked for and price it straight away. It is filed as a request like any other, so the document, the finance view and the shipment all work the same.',
    existingClient: 'Client on file',
    newClient: '— someone new —',
    newClientHint:
      'Choose a client already on file, or type the details of a new one. Nothing here is sent to them.',
    clientRequired: 'Name the client: choose one on file, or type a company or contact.',
    clientEmailHint: 'Where the offer will be sent. It can be added later.',
    itemsHint: 'What the client asked for. Prices come next, on the pricing page.',
    createAndPrice: 'Create and price',
    createAndPriceHint: 'Saves the request and opens it for pricing. The client is not notified.',
  },
  ar: {
    newQuotation: 'عرض سعر جديد',
    newQuotationIntro:
      'لعميل لم يرسل طلبًا عبر الموقع — مكالمة أو بريد إلكتروني أو اجتماع. سجّل ما طلبه وسعّره مباشرة. يُحفظ كطلب عادي، فتعمل الوثيقة وشاشة المالية والشحنة كما هي.',
    existingClient: 'عميل مسجّل',
    newClient: '— عميل جديد —',
    newClientHint: 'اختر عميلاً مسجّلاً، أو أدخل بيانات عميل جديد. لا يُرسل أي شيء هنا إليه.',
    clientRequired: 'حدِّد العميل: اختر عميلاً مسجّلاً أو أدخل اسم الشركة أو جهة الاتصال.',
    clientEmailHint: 'العنوان الذي سيُرسل إليه العرض. يمكن إضافته لاحقًا.',
    itemsHint: 'ما طلبه العميل. تأتي الأسعار بعد ذلك في صفحة التسعير.',
    createAndPrice: 'إنشاء وتسعير',
    createAndPriceHint: 'يحفظ الطلب ويفتحه للتسعير. لا يتم إشعار العميل.',
  },
  de: {
    newQuotation: 'Neues Angebot',
    newQuotationIntro:
      'Für einen Kunden, der keine Anfrage über die Website gesendet hat — ein Anruf, eine E-Mail, ein Gespräch. Halten Sie fest, was er wünscht, und bepreisen Sie es sofort. Es wird wie jede andere Anfrage abgelegt, sodass Dokument, Finanzübersicht und Sendung unverändert funktionieren.',
    existingClient: 'Erfasster Kunde',
    newClient: '— neuer Kunde —',
    newClientHint:
      'Wählen Sie einen bereits erfassten Kunden oder geben Sie die Daten eines neuen ein. Nichts davon wird an ihn gesendet.',
    clientRequired:
      'Benennen Sie den Kunden: einen erfassten auswählen oder Firma bzw. Ansprechpartner eingeben.',
    clientEmailHint: 'Wohin das Angebot geht. Kann später ergänzt werden.',
    itemsHint: 'Was der Kunde angefragt hat. Die Preise folgen auf der Preisseite.',
    createAndPrice: 'Anlegen und bepreisen',
    createAndPriceHint:
      'Speichert die Anfrage und öffnet sie zur Bepreisung. Der Kunde wird nicht benachrichtigt.',
  },
  fr: {
    newQuotation: 'Nouveau devis',
    newQuotationIntro:
      "Pour un client qui n'a pas envoyé de demande via le site — un appel, un courriel, une rencontre. Notez ce qu'il demande et chiffrez-le aussitôt. La demande est enregistrée comme toute autre : le document, la vue financière et l'expédition fonctionnent à l'identique.",
    existingClient: 'Client enregistré',
    newClient: '— nouveau client —',
    newClientHint:
      "Choisissez un client déjà enregistré, ou saisissez les coordonnées d'un nouveau. Rien de tout cela ne lui est envoyé.",
    clientRequired:
      'Indiquez le client : choisissez-en un enregistré, ou saisissez une société ou un contact.',
    clientEmailHint: "Où le devis sera envoyé. Peut être renseigné plus tard.",
    itemsHint: 'Ce que le client a demandé. Les prix viennent ensuite, sur la page de tarification.',
    createAndPrice: 'Créer et chiffrer',
    createAndPriceHint:
      "Enregistre la demande et l'ouvre pour chiffrage. Le client n'est pas averti.",
  },
  'zh-CN': {
    newQuotation: '新建报价',
    newQuotationIntro:
      '适用于未通过网站提交询价的客户——来电、邮件或当面洽谈。记录客户所需并立即报价。系统会将其存为普通询价，因此报价单、财务视图与发运流程均照常运作。',
    existingClient: '已有客户',
    newClient: '— 新客户 —',
    newClientHint: '选择已有客户，或填写新客户的资料。此处内容不会发送给客户。',
    clientRequired: '请指明客户：选择已有客户，或填写公司名称或联系人。',
    clientEmailHint: '报价单的发送地址，可稍后补充。',
    itemsHint: '客户所需的货品。价格将在报价页面填写。',
    createAndPrice: '创建并报价',
    createAndPriceHint: '保存该询价并进入报价页面。不会通知客户。',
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
