import { describe, expect, it } from 'vitest'
import { rfqClientName } from '../utils'

/**
 * The chain these tests pin down was wrong in two places at once, in opposite
 * ways: the RFQ list loaded neither guest field, and the finance list loaded
 * `guestCompany` but not `guestName`. Since the public form asks for a name
 * and makes the company optional, almost every guest request landed on the
 * fallback and read as an em dash.
 */
describe('rfqClientName', () => {
  it('prefers the organization, because the column names the client', () => {
    expect(
      rfqClientName({
        organization: { name: 'Khairy Construction' },
        createdBy: { name: 'Hossam Khairy' },
      })
    ).toBe('Khairy Construction')
  })

  it('falls back to the company a guest typed', () => {
    expect(rfqClientName({ guestCompany: 'Zadna International', guestName: 'Procurement' })).toBe(
      'Zadna International'
    )
  })

  it('names the person when there is no company at all', () => {
    expect(rfqClientName({ createdBy: { name: 'Hossam Khairy' } })).toBe('Hossam Khairy')
  })

  it('names a guest who gave no company — the case that was showing a dash', () => {
    expect(rfqClientName({ organization: null, createdBy: null, guestName: 'Hossam Khairy' })).toBe(
      'Hossam Khairy'
    )
  })

  it('treats an empty company as absent, since the form can submit one', () => {
    expect(rfqClientName({ guestCompany: '', guestName: 'Hossam Khairy' })).toBe('Hossam Khairy')
  })

  it('falls back when nothing identifies the requester', () => {
    expect(rfqClientName({})).toBe('—')
    expect(rfqClientName({ organization: null, createdBy: null }, 'Unknown')).toBe('Unknown')
  })

  it('tolerates a user row whose name was never set', () => {
    expect(rfqClientName({ createdBy: { name: null }, guestName: 'Hossam Khairy' })).toBe(
      'Hossam Khairy'
    )
  })
})
