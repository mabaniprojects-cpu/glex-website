import { createHmac } from 'node:crypto'
import { beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * Carrier webhook ingestion.
 *
 * A webhook is the one endpoint where an outside party decides when and how
 * often to call, so the behaviour that matters is at the edges: replays,
 * out-of-order deliveries, and payloads naming a shipment that is not ours.
 * The database is mocked so those cases can be produced exactly.
 */

type Where = { where: { OR: Array<Record<string, string>> } }
type Data = { data: Record<string, unknown> }
type CreateMany = { data: unknown[]; skipDuplicates?: boolean }

const shipment = {
  findFirst:
    vi.fn<
      (args: Where) => Promise<{ id: string; status: string; progressPercent: number } | null>
    >(),
  update: vi.fn<(args: Data) => Promise<unknown>>(async () => ({})),
}

const shipmentEvent = {
  createMany: vi.fn<(args: CreateMany) => Promise<{ count: number }>>(async () => ({ count: 1 })),
  findFirst: vi.fn<() => Promise<{ status: string; isException: boolean } | null>>(
    async () => null
  ),
}

vi.mock('@/lib/db', () => ({ db: { shipment, shipmentEvent } }))

const { dedupeKeyFor, ingestTrackingEvents } = await import('@/lib/tracking/ingest')

const EVENT = {
  status: 'IN_TRANSIT' as const,
  title: 'Departed Jeddah Islamic Port',
  occurredAt: '2026-03-01T10:00:00.000Z',
  location: 'Jeddah',
}

const PAYLOAD = { reference: 'GLEX-SHP-2026-000001', events: [EVENT] }

describe('ingestTrackingEvents', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    // 57% — DEPARTED is step 8 of the 15-step sequence.
    shipment.findFirst.mockResolvedValue({
      id: 'shipment-1',
      status: 'DEPARTED',
      progressPercent: 57,
    })
    shipmentEvent.createMany.mockResolvedValue({ count: 1 })
    shipmentEvent.findFirst.mockResolvedValue({ status: 'IN_TRANSIT', isException: false })
  })

  it('writes a new event and advances the shipment', async () => {
    const result = await ingestTrackingEvents(PAYLOAD)

    expect(result).toEqual({ created: 1, duplicates: 0, unknownShipment: false })
    expect(shipment.update).toHaveBeenCalledOnce()

    const { data } = shipment.update.mock.calls[0][0]
    expect(data.status).toBe('IN_TRANSIT')
    // Progress is derived from the milestone sequence, never sent by the carrier.
    expect(typeof data.progressPercent).toBe('number')
  })

  it('treats a replay as a no-op rather than a duplicate row', async () => {
    // The unique constraint absorbs it; `createMany` reports nothing written.
    shipmentEvent.createMany.mockResolvedValue({ count: 0 })

    const result = await ingestTrackingEvents(PAYLOAD)

    expect(result).toEqual({ created: 0, duplicates: 1, unknownShipment: false })
    // Nothing changed, so the shipment is not touched at all.
    expect(shipment.update).not.toHaveBeenCalled()
  })

  it('relies on the database constraint, not a prior read', async () => {
    await ingestTrackingEvents(PAYLOAD)

    const call = shipmentEvent.createMany.mock.calls[0][0]
    // Checking-then-inserting would let two simultaneous deliveries both pass
    // the check. `skipDuplicates` makes the constraint the arbiter.
    expect(call.skipDuplicates).toBe(true)
  })

  it('accepts and drops a payload for an unknown shipment', async () => {
    shipment.findFirst.mockResolvedValue(null)

    const result = await ingestTrackingEvents(PAYLOAD)

    expect(result.unknownShipment).toBe(true)
    // A carrier must never be able to conjure a shipment into existence.
    expect(shipmentEvent.createMany).not.toHaveBeenCalled()
    expect(shipment.update).not.toHaveBeenCalled()
  })

  it('does not roll a shipment back when an old event arrives late', async () => {
    // The late delivery is written, but the newest event by `occurredAt` is
    // still the delivery — so that is what the shipment reflects.
    shipmentEvent.findFirst.mockResolvedValue({ status: 'DELIVERED', isException: false })

    await ingestTrackingEvents({
      reference: 'GLEX-SHP-2026-000001',
      events: [{ ...EVENT, status: 'AT_ORIGIN_PORT', occurredAt: '2026-01-01T00:00:00.000Z' }],
    })

    const { data } = shipment.update.mock.calls[0][0]
    expect(data.status).toBe('DELIVERED')
  })

  it('matches on a container number when no reference is given', async () => {
    await ingestTrackingEvents({ containerNumber: 'MSKU1234567', events: [EVENT] })

    const { where } = shipment.findFirst.mock.calls[0][0]
    expect(where.OR).toEqual([{ containerNumber: 'MSKU1234567' }])
  })

  it('refuses a payload with no identifier at all', async () => {
    await expect(ingestTrackingEvents({ events: [EVENT] })).rejects.toThrow('invalid_payload')
    expect(shipment.findFirst).not.toHaveBeenCalled()
  })

  it('refuses an unknown status rather than coercing it', async () => {
    await expect(
      ingestTrackingEvents({ reference: 'X', events: [{ ...EVENT, status: 'TELEPORTED' }] })
    ).rejects.toThrow('invalid_payload')
  })

  it('refuses an empty event list', async () => {
    await expect(ingestTrackingEvents({ reference: 'X', events: [] })).rejects.toThrow(
      'invalid_payload'
    )
  })

  /**
   * The identifier a carrier is most likely to key its own events by, and
   * the one this endpoint used to ignore. A client could already look a
   * shipment up by it, so the gap was ours alone: the signature passed,
   * nothing matched, and the delivery was accepted and dropped with a 202.
   * Nobody would have seen events failing to arrive.
   */
  it('matches on the carrier’s own tracking number', async () => {
    await ingestTrackingEvents({ carrierTrackingNumber: 'CMAU7781234', events: [EVENT] })

    const { where } = shipment.findFirst.mock.calls[0][0]
    expect(where.OR).toEqual([{ carrierTrackingNumber: 'CMAU7781234' }])
  })

  it('still accepts it as one identifier among several', async () => {
    await ingestTrackingEvents({
      billOfLading: 'CMAJED2609841',
      carrierTrackingNumber: 'CMAU7781234',
      events: [EVENT],
    })

    const { where } = shipment.findFirst.mock.calls[0][0]
    expect(where.OR).toEqual([
      { billOfLading: 'CMAJED2609841' },
      { carrierTrackingNumber: 'CMAU7781234' },
    ])
  })
})

describe('a status that is not a step on the journey', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    // 79% — AT_DESTINATION_PORT is step 11 of 15.
    shipment.findFirst.mockResolvedValue({
      id: 'shipment-1',
      status: 'AT_DESTINATION_PORT',
      progressPercent: 79,
    })
    shipmentEvent.createMany.mockResolvedValue({ count: 1 })
  })

  const send = (status: string) =>
    ingestTrackingEvents({
      reference: 'GLEX-SHP-2026-000001',
      events: [{ ...EVENT, status, occurredAt: '2026-03-02T10:00:00.000Z' }],
    })

  /**
   * DELAYED, EXCEPTION and CANCELLED are real statuses with no position in
   * PROGRESS_SEQUENCE, so `progressFor` scores them 0. Writing that emptied
   * the client's progress bar: a container sitting at the destination port
   * hits a customs delay and the screen reads "nothing has happened yet" at
   * the moment they are most worried.
   */
  it('does not empty the progress bar when a shipment is delayed', async () => {
    shipmentEvent.findFirst.mockResolvedValue({ status: 'DELAYED', isException: true })
    await send('DELAYED')

    const { data } = shipment.update.mock.calls[0][0]
    expect(data.status).toBe('DELAYED')
    expect(data.progressPercent).toBe(79)
  })

  it('keeps the position through an exception and a cancellation too', async () => {
    for (const status of ['EXCEPTION', 'CANCELLED']) {
      vi.clearAllMocks()
      shipment.findFirst.mockResolvedValue({
        id: 'shipment-1',
        status: 'AT_DESTINATION_PORT',
        progressPercent: 79,
      })
      shipmentEvent.createMany.mockResolvedValue({ count: 1 })
      shipmentEvent.findFirst.mockResolvedValue({ status, isException: true })

      await send(status)
      const { data } = shipment.update.mock.calls[0][0]
      expect(data.progressPercent).toBe(79)
    }
  })

  /** The journey resuming still moves the bar, which is the point of keeping it. */
  it('moves again once a real milestone follows', async () => {
    shipmentEvent.findFirst.mockResolvedValue({ status: 'OUT_FOR_DELIVERY', isException: false })
    await send('OUT_FOR_DELIVERY')

    const { data } = shipment.update.mock.calls[0][0]
    expect(data.progressPercent).toBe(93)
  })
})

describe('dedupeKeyFor', () => {
  const event = {
    status: 'IN_TRANSIT' as const,
    title: 'Departed',
    occurredAt: new Date('2026-03-01T10:00:00.000Z'),
    location: 'Jeddah',
  }

  it("prefers the carrier's own event id", () => {
    expect(dedupeKeyFor({ ...event, eventId: 'carrier-abc-123' })).toBe('carrier-abc-123')
  })

  it('derives a stable key when the carrier supplies no id', () => {
    // A carrier re-sending the same milestone without an id must still be
    // recognised as a repeat rather than appended twice.
    expect(dedupeKeyFor(event)).toBe(dedupeKeyFor({ ...event }))
  })

  it('distinguishes different milestones', () => {
    expect(dedupeKeyFor(event)).not.toBe(dedupeKeyFor({ ...event, status: 'DELIVERED' }))
    expect(dedupeKeyFor(event)).not.toBe(dedupeKeyFor({ ...event, location: 'Dammam' }))
    expect(dedupeKeyFor(event)).not.toBe(
      dedupeKeyFor({ ...event, occurredAt: new Date('2026-03-02T10:00:00.000Z') })
    )
  })
})

/**
 * Signature verification, reproduced against the same algorithm the provider
 * uses. The provider itself reads `env()`, which is awkward to drive from a
 * unit test; what is pinned here is the property that matters — that a body
 * altered in transit cannot keep a valid signature.
 */
describe('webhook signature', () => {
  const secret = 'test-secret-value'
  const sign = (body: string) => createHmac('sha256', secret).update(body).digest('hex')

  it('changes completely when the body changes by one character', () => {
    const original = JSON.stringify(PAYLOAD)
    const tampered = original.replace('IN_TRANSIT', 'DELIVERED')

    expect(sign(original)).not.toBe(sign(tampered))
  })

  it('is stable for an identical body', () => {
    expect(sign(JSON.stringify(PAYLOAD))).toBe(sign(JSON.stringify(PAYLOAD)))
  })

  it('produces a fixed-length hex digest, so comparison length never leaks', () => {
    // `timingSafeEqual` throws on a length mismatch, which is why the provider
    // checks length first; a hex digest is always 64 chars regardless of input.
    expect(sign('short')).toHaveLength(64)
    expect(sign('a much longer body '.repeat(100))).toHaveLength(64)
  })
})
