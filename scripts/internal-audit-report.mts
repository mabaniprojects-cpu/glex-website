import { createWriteStream } from 'node:fs'
import path from 'node:path'
import PDFDocument from 'pdfkit'
import { GLEX_COMPANY } from '../src/lib/company'
import { drawText, measureText, registerDocumentFonts } from '../src/lib/pdf-text'

/**
 * The internal audit report on the Bahra quotation leak allegation.
 *
 * Built on the project's own Arabic text engine rather than a generic PDF
 * writer: Arabic needs contextual shaping and the bidirectional algorithm, and
 * `pdf-text` already solves both for the quotation documents. Every string
 * here is drawn right-to-left through it.
 *
 * Run from the app directory - `registerDocumentFonts` resolves the embedded
 * faces against `process.cwd()/public/fonts`.
 */

// --- Page geometry ---------------------------------------------------------

const PAGE = { width: 595.28, height: 841.89 }
const MARGIN = 56
const CONTENT = PAGE.width - MARGIN * 2
const FOOT = PAGE.height - 78

// --- Brand -----------------------------------------------------------------

const GREEN = '#017A4D'
const DEEP = '#01462C'
const INK = '#0F2B22'
const MUTED = '#6C7C73'
const RULE = '#D9E0D3'
const BAND = '#F2F5EF'

const doc = new PDFDocument({
  size: [PAGE.width, PAGE.height],
  margins: { top: MARGIN, bottom: MARGIN, left: MARGIN, right: MARGIN },
  autoFirstPage: false,
  info: {
    Title: 'تقرير تحقيق داخلي - بلاغ تسريب عرض سعر',
    Author: 'الرقابة الداخلية - شركة جلكس',
  },
})

const out = path.join(process.cwd(), '..', 'GLEX-IA-2026-001-تقرير-تحقيق-داخلي.pdf')
doc.pipe(createWriteStream(out))
registerDocumentFonts(doc)

let y = MARGIN
let page = 0

/** Right-to-left body text. Returns nothing; the cursor moves itself. */
function rtl(
  text: string,
  opts: { size?: number; bold?: boolean; color?: string; gap?: number; indent?: number } = {}
) {
  const indent = opts.indent ?? 0
  const size = opts.size ?? 10.5
  const style = {
    x: MARGIN,
    width: CONTENT - indent,
    size,
    bold: opts.bold,
    color: opts.color ?? INK,
    align: 'start' as const,
    rtl: true,
    lineGap: 2,
  }
  // The whole wrapped paragraph is measured before anything is drawn. Guessing
  // at two lines is what printed section 8 straight over the page footer.
  if (y + measureText(doc, text, { ...style, y: 0 }) > FOOT) newPage()
  y = drawText(doc, text, { ...style, y })
  y += opts.gap ?? 7
}

function heading(text: string) {
  if (y + 46 > FOOT) newPage()
  y += 6
  // A short rule under the number keeps the eye on the section order.
  doc.rect(MARGIN, y, CONTENT, 24).fill(BAND)
  drawText(doc, text, {
    x: MARGIN + 10,
    y: y + 5.5,
    width: CONTENT - 20,
    size: 12,
    bold: true,
    color: DEEP,
    align: 'start',
    rtl: true,
  })
  y += 34
}

/** One label/value row. The label sits on the right, as the reading starts there. */
/**
 * One label/value row. The label sits on the right, as the reading starts there.
 *
 * `ltr` draws the value as its own left-to-right field. It is required for any
 * Latin value made of more than one group - "2026-12-01 14:09:14 UTC" or a
 * phone number - because in a right-to-left line the groups are ordered
 * right-to-left against each other and the value comes out backwards. Verified
 * by rendering the alternatives: bidi control characters fix the order but
 * print as visible question marks, and hyphens do not bind the groups at all.
 */
function row(label: string, value: string, ltr = false) {
  const labelWidth = 150
  const valueWidth = CONTENT - labelWidth - 12
  const valueStyle = {
    x: MARGIN,
    width: valueWidth,
    size: 10,
    color: INK,
    align: (ltr ? 'end' : 'start') as 'start' | 'end',
    rtl: !ltr,
  }
  const measured = measureText(doc, value, { ...valueStyle, y: 0 })
  const height = Math.max(measured, 15) + 9
  if (y + height > FOOT) newPage()

  drawText(doc, label, {
    x: MARGIN + CONTENT - labelWidth,
    y: y + 2,
    width: labelWidth,
    size: 10,
    bold: true,
    color: MUTED,
    align: 'start',
    rtl: true,
  })
  drawText(doc, value, { ...valueStyle, y: y + 2 })
  y += height
  doc.moveTo(MARGIN, y - 3).lineTo(MARGIN + CONTENT, y - 3).lineWidth(0.5).stroke(RULE)
  y += 5
}

/** A numbered or bulleted point, indented from the right margin. */
function point(marker: string, text: string) {
  const indent = 22
  const size = 10.5
  const height = measureText(doc, text, {
    x: MARGIN,
    y: 0,
    width: CONTENT - indent,
    size,
    color: INK,
    align: 'start',
    rtl: true,
    lineGap: 2,
  })
  if (y + height + 6 > FOOT) newPage()

  drawText(doc, marker, {
    x: MARGIN + CONTENT - indent,
    y,
    width: indent,
    size,
    bold: true,
    color: GREEN,
    align: 'start',
    rtl: true,
  })
  y = drawText(doc, text, {
    x: MARGIN,
    y,
    width: CONTENT - indent,
    size,
    color: INK,
    align: 'start',
    rtl: true,
    lineGap: 2,
  })
  y += 7
}

/**
 * Breaks the page early when a block would not fit whole.
 *
 * Used before the closing section: without it the conclusion ended one page
 * and the signature sat alone on the next, which reads as a printing fault
 * rather than a deliberate layout.
 */
function reserve(height: number) {
  if (y + height > FOOT) newPage()
}

function newPage() {
  doc.addPage()
  page += 1
  // Running head, so a detached page still names its source.
  try {
    doc.image(
      path.join(process.cwd(), 'public', 'brand', 'glex-logo-nav@2x.png'),
      MARGIN + CONTENT - 52,
      20,
      { fit: [52, 24] }
    )
  } catch {
    drawText(doc, 'شركة جلكس', {
      x: MARGIN,
      y: 28,
      width: CONTENT,
      size: 8,
      color: MUTED,
      align: 'start',
      rtl: true,
    })
  }
  drawText(doc, 'الرقابة الداخلية', {
    x: MARGIN,
    y: 30,
    width: CONTENT - 62,
    size: 8,
    color: MUTED,
    align: 'start',
    rtl: true,
  })
  drawText(doc, `GLEX-IA-2026-001`, {
    x: MARGIN,
    y: 28,
    width: CONTENT,
    size: 8,
    color: MUTED,
    align: 'end',
    rtl: true,
  })
  doc.moveTo(MARGIN, 42).lineTo(MARGIN + CONTENT, 42).lineWidth(0.5).stroke(RULE)

  drawText(doc, `صفحة ${page}`, {
    x: MARGIN,
    y: PAGE.height - 42,
    width: CONTENT,
    size: 8,
    color: MUTED,
    align: 'center',
    rtl: true,
  })
  drawText(doc, 'سري — للاستخدام الداخلي والأطراف المعنية', {
    x: MARGIN,
    y: PAGE.height - 42,
    width: CONTENT,
    size: 8,
    color: MUTED,
    align: 'start',
    rtl: true,
  })
  y = 60
}

// --- Cover -----------------------------------------------------------------

doc.addPage()
doc.rect(0, 0, PAGE.width, 210).fill(DEEP)
doc.rect(0, 210, PAGE.width, 6).fill(GREEN)

// The white mark, set against the green band. A missing file must not stop a
// report from being produced, so the name is drawn instead.
const LOGO_W = 155
try {
  doc.image(
    path.join(process.cwd(), 'public', 'brand', 'glex-logo-white.png'),
    PAGE.width - MARGIN - LOGO_W,
    46,
    { fit: [LOGO_W, 72] }
  )
} catch {
  drawText(doc, 'شركة جلكس للتصدير', {
    x: MARGIN,
    y: 56,
    width: CONTENT,
    size: 20,
    bold: true,
    color: '#FFFFFF',
    align: 'start',
    rtl: true,
  })
}

drawText(doc, 'الرقابة الداخلية', {
  x: MARGIN,
  y: 132,
  width: CONTENT,
  size: 15,
  bold: true,
  color: '#FFFFFF',
  align: 'start',
  rtl: true,
})
drawText(doc, 'Internal Audit  ·  عضو مجموعة مباني الجزيرة القابضة', {
  x: MARGIN,
  y: 160,
  width: CONTENT,
  size: 9.5,
  color: '#94C4AF',
  align: 'start',
  rtl: true,
})

let cy = 242
cy = drawText(doc, 'تقرير تحقيق داخلي', {
  x: MARGIN,
  y: cy,
  width: CONTENT,
  size: 27,
  bold: true,
  color: DEEP,
  align: 'start',
  rtl: true,
})
cy += 14
cy = drawText(doc, 'بشأن بلاغ تسريب عرض سعر صادر من شركة بحرة المتطورة لصناعة الكابلات', {
  x: MARGIN,
  y: cy,
  width: CONTENT,
  size: 14,
  color: MUTED,
  align: 'start',
  rtl: true,
  lineGap: 4,
})

cy += 30
doc.rect(MARGIN, cy, CONTENT, 1.5).fill(GREEN)
cy += 22

y = cy
const coverRows: [string, string, boolean?][] = [
  ['رقم التقرير', 'GLEX-IA-2026-001', true],
  ['تاريخ الإصدار', '6 ديسمبر 2026م'],
  ['الجهة المُصدِرة', 'الرقابة الداخلية — شركة جلكس للتصدير'],
  ['موضوع البلاغ', 'ادعاء بتسريب عرض سعر رقم 10322214-1'],
  ['الجهة مقدّمة البلاغ', 'شركة بحرة المتطورة لصناعة الكابلات المحدودة'],
  ['تاريخ ورود البلاغ', '6 ديسمبر 2026م'],
  ['التصنيف', 'سري — للاستخدام الداخلي ومشاركة الأطراف المعنية'],
]
for (const [k, v, l] of coverRows) row(k, v, l)

y += 12
const boxTop = y
const boxHeight = 72
doc.rect(MARGIN, boxTop, CONTENT, boxHeight).fill(BAND)
drawText(doc, 'إفادة بالنتيجة', {
  x: MARGIN + 14,
  y: boxTop + 11,
  width: CONTENT - 28,
  size: 11,
  bold: true,
  color: DEEP,
  align: 'start',
  rtl: true,
})
drawText(
  doc,
  'لم يُسفر الفحص عن أي دليل يربط أياً من منسوبي شركة جلكس بتسريب المستند محل البلاغ، ولم يمر المستند على أي من أنظمة الشركة.',
  {
    x: MARGIN + 14,
    y: boxTop + 32,
    width: CONTENT - 28,
    size: 10.5,
    color: INK,
    align: 'start',
    rtl: true,
    lineGap: 3,
  }
)

// --- Company details, foot of the cover ------------------------------------

// Registration facts come from the canonical module rather than being retyped:
// a CR or VAT number that disagrees with the quotations GLEX issues would be
// the first thing a recipient notices.
const BLOCK_H = 76
const footTop = Math.min(Math.max(boxTop + boxHeight + 20, 700), PAGE.height - 44 - BLOCK_H)
if (footTop < boxTop + boxHeight + 8) throw new Error('cover details would overlap the findings box')
doc.moveTo(MARGIN, footTop).lineTo(MARGIN + CONTENT, footTop).lineWidth(1.5).stroke(GREEN)

const details: [string, boolean, boolean?][] = [
  ['شركة جلكس للتصدير  —  Global Export House', true],
  [
    'السجل التجاري: ' +
      GLEX_COMPANY.crNumber +
      '   ·   الرقم الضريبي: ' +
      GLEX_COMPANY.vatNumber,
    false,
  ],
  ['برج طريق الملك، الدور العاشر، مكتب 03، حي الشاطئ، ص.ب 442، جدة 21411، المملكة العربية السعودية', false],
  [GLEX_COMPANY.phoneDisplay + '   ·   www.exporthouse.com.sa', false, true],
]

let fy = footTop + 11
for (const [line, strong, ltr] of details) {
  fy = drawText(doc, line, {
    x: MARGIN,
    y: fy,
    width: CONTENT,
    size: strong ? 9.5 : 8.5,
    bold: strong,
    color: strong ? DEEP : MUTED,
    align: ltr ? 'end' : 'start',
    rtl: !ltr,
  })
  fy += 3.5
}

// --- 1. Executive summary --------------------------------------------------

newPage()
heading('1 — الملخص التنفيذي')

rtl(
  'بناءً على البلاغ الوارد من شركة بحرة المتطورة لصناعة الكابلات، والذي أفاد بأن عرض السعر رقم 10322214-1 قد تم تسريبه إلى السوق من قِبل أحد منسوبي شركة جلكس، باشرت الرقابة الداخلية فحصاً فنياً شاملاً شمل أنظمة الشركة وسجلات البريد الإلكتروني والبيانات الوصفية للمستند والصور المرفقة بالبلاغ.'
)
rtl(
  'خلص الفحص إلى أن المستند لم يُسجَّل في أي من أنظمة شركة جلكس، وأن سجلات البريد لمجموعة الشركات لا تُظهر أي مراسلة مع شركة بحرة خلال الفترة محل الفحص، وأن المستند قد أُرسل أصلاً عبر تطبيق واتساب ولم يمر على أي خادم تابع للشركة. كما تبيّن من إفادة ممثل شركة بحرة أن الصورة وصلت إليه عبر أحد التجار ثم عن طريق طرف ثالث، أي أن بداية سلسلة التداول غير محددة لدى الجهة مقدّمة البلاغ نفسها.'
)
rtl(
  'وعليه، فإن الادعاء — بصيغته الحالية — غير مدعوم بأي دليل، ولا يمكن اتخاذ أي إجراء بحق أي موظف استناداً إليه.',
  { bold: true }
)

// --- 2. The document -------------------------------------------------------

heading('2 — وصف المستند محل البلاغ')

const docRows: [string, string, boolean?][] = [
  ['نوع المستند', 'عرض سعر (Sales Quotation)'],
  ['الجهة المُصدِرة', 'شركة بحرة المتطورة لصناعة الكابلات المحدودة — جدة'],
  ['المرجع', '10322214-1', true],
  ['تاريخ العرض', '1 ديسمبر 2026م'],
  ['الجهة المرسل إليها', 'مباني الجزيرة العربية'],
  ['عدد البنود', '5 بنود كابلات نحاسية'],
  ['الإجمالي', '227,409.61 ريال سعودي'],
  ['مدة سريان العرض', 'يوم واحد فقط (حسب البند 7 من الشروط)'],
  ['أساس التسعير', 'تسليم أرض المصنع EX-FACTORY، مرتبط بسعر النحاس في بورصة لندن'],
  ['الموقّع على العرض', 'م. تميم مصطفى برغل — نائب أول الرئيس للمشاريع والتصدير'],
]
for (const [k, v, l] of docRows) row(k, v, l)

// --- 3. Metadata -----------------------------------------------------------

heading('3 — نتائج فحص البيانات الوصفية للمستند')

rtl(
  'تم فحص ملف PDF الأصلي على مستوى البايت. ويُعد هذا الفحص من أقوى الأدلة المتاحة في هذه الواقعة، لأن البيانات الوصفية تُكتب آلياً من النظام المُصدِر ولا تخضع لتدخل المستخدم.'
)

const metaRows: [string, string, boolean?][] = [
  ['النظام المُصدِر', 'Microsoft Reporting Services 2022.1.0.0', true],
  ['لحظة الإصدار', '2026-12-01 14:09:14 UTC', true],
  ['ما يوافق بتوقيت الرياض', 'الساعة 17:09 من يوم 1 ديسمبر 2026م'],
  ['عدد مرات الحفظ', 'مرة واحدة فقط — لم يُعَد حفظ الملف ولم يُعدَّل بعد إصداره'],
  ['التعليقات والتوقيعات', 'لا يوجد'],
  ['بصمة الملف SHA-256', '22e7036adb17f39b9cbd5d79248832054a2fb5ac3c87df96d7b60df226b03c41', true],
]
for (const [k, v, l] of metaRows) row(k, v, l)

rtl(
  'الدلالة: الملف المتداول مطابق تماماً للنسخة الأصلية كما صدرت من نظام شركة بحرة، ولم يُفتح ويُعَد حفظه من قِبل أي طرف. أي أن من بحوزته قد حصل على نسخة مباشرة من التوزيع الأصلي للمستند.',
  { bold: true }
)

// --- 4. Images -------------------------------------------------------------

heading('4 — نتائج فحص الصور المرفقة بالبلاغ')

rtl(
  'تم فحص الصورتين المرفقتين من شركة بحرة فحصاً كاملاً لجميع مقاطع الملف (Marker Segments). وفيما يلي النتيجة:'
)
point('•', 'لا يحتوي أي من الملفين على مقطع APP1، وهو الموضع الوحيد الذي تُخزَّن فيه بيانات التاريخ والجهاز والموقع الجغرافي.')
point('•', 'جميع مقاطع البيانات الوصفية الأخرى (APP2 حتى APP15) غير موجودة، ولا يوجد تعليق نصي، ولا توجد أي بايتات مُلحقة بعد نهاية الصورة.')
point('•', 'الملفان أُعيد ترميزهما بواسطة تطبيق واتساب (ترميز متدرج، وارتفاع محدود بـ 1600 بكسل)، وهو ما يمحو البيانات الوصفية نهائياً.')
point('•', 'لقطة الشاشة لا تحمل أصلاً أي بيانات موقع جغرافي، لأنها ليست صورة كاميرا.')

rtl(
  'ما أمكن استخلاصه من محتوى الصورة نفسها: التُقطت الساعة 10:13 صباحاً، ومستوى البطارية 25%، وواجهة الجهاز معرّبة (اتجاه من اليمين لليسار)، وكان المستند مفتوحاً من داخل تطبيق فيسبوك/ماسنجر وليس واتساب — ما يشير إلى أن الملف كان قد انتقل إلى منصة أخرى قبل لحظة التقاط الصورة.'
)

// --- 5. Systems ------------------------------------------------------------

heading('5 — نطاق الفحص على أنظمة الشركة')

const scope: [string, string][] = [
  ['أنظمة جلكس الإلكترونية', 'لا يوجد أي أثر للمستند أو لبنوده أو لأسعاره'],
  ['سجلات البريد الإلكتروني', '3,105 سجل للفترة 26 نوفمبر – 6 ديسمبر 2026م'],
  ['نتيجة البحث عن «بحرة»', 'صفر — لا مراسلات صادرة ولا واردة'],
  ['عدد الصناديق البريدية المشمولة', '96 صندوقاً'],
  ['الرسائل الصادرة خارجياً', '554 رسالة من 24 مُرسِلاً — جميعها موثّقة ومراجَعة'],
]
for (const [k, v] of scope) row(k, v)

rtl(
  'ملاحظة منهجية: أظهرت المحاولة الأولى للفحص نتيجة سلبية مضللة بسبب إعداد افتراضي في أداة تتبع البريد كان يُخفي الرسائل الناجحة ويعرض المرفوضة فقط. وبعد تصحيح الإعداد ارتفع عدد السجلات من 453 إلى 3,110 سجلاً. وقد أُعيد الفحص بالكامل بعد التصحيح، وهذه النتائج مبنية على السجل الكامل.'
)
rtl(
  'وبما أن عرض السعر أُرسل عبر تطبيق واتساب، فإن غياب أي أثر له في سجلات البريد هو النتيجة المتوقعة والصحيحة، ولا يُعد نقصاً في الفحص.'
)

// --- 6. Timeline -----------------------------------------------------------

heading('6 — التسلسل الزمني')

const timeline: [string, string][] = [
  ['1 ديسمبر — 17:09', 'إصدار الملف من نظام التقارير لدى شركة بحرة'],
  ['2 ديسمبر', 'انتهاء سريان العرض (مدة السريان يوم واحد)'],
  ['3 ديسمبر — 10:13 ص', 'التقاط صورة الشاشة للمستند على جهاز جوال'],
  ['3 ديسمبر — 6:33 م', 'وصول الصورة إلى ممثل شركة بحرة عبر طرف ثالث'],
  ['6 ديسمبر', 'ورود البلاغ إلى شركة جلكس ومباشرة التحقيق'],
]
for (const [k, v] of timeline) row(k, v)

rtl(
  'وقد أكد ممثل شركة بحرة في إفادته أن الصورة وصلته «بعد يومين من إرسال عرض السعر»، وأنها «أُخذت الساعة 10:13 صباحاً»، ثم أُرسلت «لأحد التجار في السوق» ومن ثم وصلت إليه «عن طريق طرف ثالث». وتتطابق هذه الإفادة مع ما توصل إليه الفحص الفني بشكل مستقل.'
)

// --- 7. Findings -----------------------------------------------------------

heading('7 — النتائج')

point('1.', 'لم يدخل المستند أنظمة شركة جلكس في أي وقت، ولا يوجد له أي أثر رقمي لدى الشركة.')
point('2.', 'لا توجد أي مراسلة بريدية مع شركة بحرة خلال فترة الفحص، صادرة كانت أو واردة.')
point('3.', 'تم سؤال الموظفين المعنيين، وأكدوا جميعاً عدم قيام أي منهم بمشاركة المستند عبر واتساب أو أي وسيلة أخرى.')
point('4.', 'أفادت الجهة مقدّمة البلاغ بأن المستند وصلها عبر تاجر ثم طرف ثالث، أي أن بداية سلسلة التداول غير معلومة لديها، ولم تُقدَّم أي قرينة تربطها بشركة جلكس.')
point('5.', 'العرض صادر على أساس التصدير — وقد نُص في ملاحظاته على عدم انطباق ضريبة القيمة المضافة على عملاء التصدير، والأسعار على أساس تسليم أرض المصنع ومرتبطة بسعر النحاس في بورصة لندن مع تدوين عوامل التغير على وجه المستند. وعليه فإن وصول الصورة إلى تاجر في السوق المحلي لا يترتب عليه أثر تجاري يُذكر، لاختلاف أساس التسعير بين التصدير والسوق المحلي. كما أن مجرد وصول الصورة إلى السوق لا يُثبت بأي حال أن مصدرها شركة جلكس.')
point('6.', 'كان المستند بحوزة فريق شركة بحرة قبل وصوله إلى أي جهة أخرى، وبالتالي فإن احتمال خروجه من داخل شركة بحرة قائم بنفس القدر، ويستوجب فحصاً مماثلاً من جهتهم.')

// --- 8. Limits -------------------------------------------------------------

heading('8 — حدود الفحص')

rtl(
  'التزاماً بالدقة، تُسجَّل الحدود التالية: لا يغطي هذا الفحص المحادثات الشخصية على تطبيقات التواصل، ولا البريد الشخصي، ولا الأجهزة الشخصية للموظفين. وبما أن المستند انتقل عبر واتساب منذ البداية، فإن إعادة توجيهه لا تترك أثراً على أي خادم تابع للشركة. وهذا القيد ينطبق على الطرفين على حد سواء: فكما لا يمكن إثبات قيام أي موظف بإعادة التوجيه، لا يمكن كذلك إثبات العكس من السجلات وحدها.'
)

// --- 9. Requests -----------------------------------------------------------

heading('9 — المطلوب من شركة بحرة')

rtl('لاستكمال التحقيق على أسس موضوعية، نرجو تزويدنا بالآتي:')
point('1.', 'صورة من محادثة واتساب التي أُرسل من خلالها عرض السعر، موضحاً فيها الرقم المُرسِل والرقم المُستقبِل وتاريخ ووقت الإرسال. هذه المعلومة وحدها تحدد من استلم الملف مباشرة من شركة بحرة.')
point('2.', 'اسم التاجر الذي وصلته الصورة بحسب إفادتكم.')
point('3.', 'هوية الحساب الذي تم إخفاء اسمه في صورة المحادثة المرسلة إلينا.')
point('4.', 'مراجعة سجل الإصدار (Execution Log) في نظام التقارير لديكم للحظة 2026-12-01 14:09:14 UTC، فهو يوضح الحساب الذي أصدر الملف، إضافةً إلى سجل التوزيع بعده.')

rtl(
  'وفي حال وجود أي مواد إضافية أو معلومات موثقة تثبت تورط أو مشاركة أحد منسوبينا، نرجو مشاركتها فوراً للتحقق منها واتخاذ الإجراءات اللازمة.',
  { bold: true }
)
rtl(
  'ونؤكد التزامنا بعدم التواصل مع أي أرقام أو أسماء ترد في المعلومات المزوّدة، وأن استخدامها سيقتصر على أغراض التحقيق الداخلي دون سواها.'
)

// --- 10. Conclusion --------------------------------------------------------

reserve(250)
heading('10 — الخلاصة')

rtl(
  'لم يُسفر الفحص الفني عن أي دليل يربط أياً من منسوبي شركة جلكس بتسريب المستند. ولا يمكن للشركة — ولا يصح لها — اتخاذ أي إجراء بحق موظف استناداً إلى لقطة شاشة وصلت إلى الجهة مقدّمة البلاغ عبر وسيط ثالث مجهول.'
)
rtl(
  'وتؤكد شركة جلكس استعدادها الكامل لاستكمال التحقيق فور ورود المعلومات المطلوبة أعلاه، وحرصها على العلاقة المهنية مع شركة بحرة المتطورة لصناعة الكابلات، وعلى الوصول إلى الحقيقة كاملة.'
)

// --- Signature and seal -----------------------------------------------------

/**
 * The closing block: signature above the name, seal to its left.
 *
 * Both marks are read from `brand-private`, which sits OUTSIDE `public/`
 * deliberately. Anything under `public/` is served by the website, and a
 * company seal and a personal signature downloadable from the open internet
 * is exactly the sort of thing this report is about.
 */
const SIGN_W = 140
const SEAL_W = 104
const SIGN_BLOCK_H = 150

y += 24
reserve(SIGN_BLOCK_H)
doc.moveTo(MARGIN, y).lineTo(MARGIN + CONTENT, y).lineWidth(0.5).stroke(RULE)

const assets = path.join(process.cwd(), '..', 'brand-private')
const signTop = y + 8

try {
  doc.image(path.join(assets, 'glex-signature.png'), MARGIN + CONTENT - SIGN_W, signTop, {
    fit: [SIGN_W, 58],
  })
} catch {
  // A report without the mark is still a report; a crash here is not.
}

try {
  doc.image(
    path.join(assets, 'glex-seal-cut.png'),
    MARGIN + CONTENT - SIGN_W - SEAL_W - 34,
    signTop + 2,
    { fit: [SEAL_W, SEAL_W] }
  )
} catch {
  /* as above */
}

const nameTop = signTop + 66
drawText(doc, 'الرقابة الداخلية', {
  x: MARGIN,
  y: nameTop,
  width: CONTENT,
  size: 11,
  bold: true,
  color: DEEP,
  align: 'start',
  rtl: true,
})
drawText(doc, 'شركة جلكس للتصدير — Global Export House', {
  x: MARGIN,
  y: nameTop + 18,
  width: CONTENT,
  size: 9.5,
  color: MUTED,
  align: 'start',
  rtl: true,
})
drawText(doc, '6 ديسمبر 2026م', {
  x: MARGIN,
  y: nameTop + 34,
  width: CONTENT,
  size: 9.5,
  color: MUTED,
  align: 'start',
  rtl: true,
})

doc.end()
console.log('written: ' + out)
