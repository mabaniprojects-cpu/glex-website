import 'dotenv/config'
import { readFileSync } from 'node:fs'
import { anthropic } from '@ai-sdk/anthropic'
import { generateObject } from 'ai'
import { EXTRACTION_PROMPT, extractionSchema, toProposal } from '../src/lib/ai/document-extraction'

/**
 * Runs the extraction against a real document and prints what came back.
 *
 * A throwaway harness for judging the prompt and the schema against paperwork
 * that actually arrives, before any of it reaches the pricing screen. Costs a
 * few cents per run.
 */

const file = process.argv[2]
const model = process.argv[3] ?? process.env.ANTHROPIC_EXTRACTION_MODEL ?? 'claude-opus-5-5'
if (!file) throw new Error('usage: try-extraction.mts <pdf> [model]')

const bytes = readFileSync(file)
console.log('document: ' + file.split(/[\\/]/).pop() + '  (' + bytes.length + ' bytes)')
console.log('model:    ' + model)
console.log('')

const started = Date.now()
const result = await generateObject({
  model: anthropic(model),
  schema: extractionSchema,
  system: EXTRACTION_PROMPT,
  messages: [
    {
      role: 'user',
      content: [
        {
          type: 'text',
          text: 'Transcribe this supplier or freight quotation. Copy every figure exactly as printed. Leave null anything the document does not state.',
        },
        { type: 'file', data: new Uint8Array(bytes), mediaType: 'application/pdf' },
      ],
    },
  ],
})

const proposal = toProposal(result.object)
const seconds = ((Date.now() - started) / 1000).toFixed(1)

console.log('=== HEADER ===')
console.log('  kind       ' + proposal.documentKind)
console.log('  supplier   ' + proposal.supplierName)
console.log('  reference  ' + proposal.documentReference)
console.log('  issued     ' + proposal.issuedOn)
console.log('  currency   ' + proposal.currency)
console.log('  validity   ' + proposal.validity)

if (proposal.goods.length) {
  console.log('')
  console.log('=== GOODS ===')
  for (const line of proposal.goods) {
    console.log(
      '  ' +
        (line.itemCode ?? '-').padEnd(14) +
        (line.quantity.value ?? line.quantity.raw ?? '-').padStart(12) +
        ' ' +
        (line.unit ?? '-').padEnd(7) +
        'unit ' +
        (
          line.unitPrice.value ?? '[' + line.unitPrice.reason + ': ' + line.unitPrice.raw + ']'
        ).padStart(12) +
        '  total ' +
        (line.lineTotal.value ?? '-').padStart(12) +
        '  ' +
        line.description.slice(0, 44)
    )
  }
}

if (proposal.services.length) {
  console.log('')
  console.log('=== SERVICES ===')
  for (const line of proposal.services) {
    console.log(
      '  ' +
        line.group.padEnd(16) +
        (line.amount.value ?? '[' + line.amount.reason + ']').padStart(12) +
        ' ' +
        (line.currency ?? '-').padEnd(5) +
        (line.rateBasis ?? '-').padEnd(14) +
        line.name.slice(0, 40)
    )
  }
}

console.log('')
console.log('=== NOTES ===')
for (const note of proposal.notes) console.log('  - ' + note.slice(0, 110))

console.log('')
console.log('=== RUN ===')
console.log('  unreadable figures: ' + proposal.unreadable)
console.log('  seconds:            ' + seconds)
console.log(
  '  tokens:             in ' + result.usage.inputTokens + '  out ' + result.usage.outputTokens
)
const cost =
  ((result.usage.inputTokens ?? 0) * 4) / 1e6 + ((result.usage.outputTokens ?? 0) * 20) / 1e6
console.log('  cost (opus rates):  $' + cost.toFixed(4))
