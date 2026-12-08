import { describe, expect, it } from 'vitest'

import {
  createShipmentSchema,
  shipmentFormSchema,
  updateShipmentSchema,
} from '@/lib/validation/shipment'

/**
 * Raising a shipment from the desk.
 *
 * The rule worth holding is that the carrier's identifiers stay optional. A
 * shipment is created the day a booking is confirmed; the bill of lading, the
 * container and the carrier's tracking number arrive days later. Requiring one
 * up front pushes somebody to invent it, and an invented tracking number is
 * worse than a blank one - it resolves for a client and shows them somebody
 * else's cargo.
 */

const MINIMUM = {
  mode: 'OCEAN' as const,
  originCountry: 'Saudi Arabia',
  destinationCountry: 'Oman',
}

describe('createShipmentSchema', () => {
  it('accepts a booking with nothing but a route', () => {
    expect(createShipmentSchema.safeParse(MINIMUM).success).toBe(true)
  })

  it('accepts one with every carrier identifier filled in', () => {
    const parsed = createShipmentSchema.safeParse({
      ...MINIMUM,
      carrier: 'CMA CGM',
      carrierTrackingNumber: 'CMAU7781234',
      containerNumber: 'TGHU4512880',
      billOfLading: 'CMAJED2609841',
      estimatedDeparture: '2026-12-20',
      estimatedArrival: '2027-01-04',
    })
    expect(parsed.success).toBe(true)
  })

  it('still needs somewhere to go', () => {
    expect(createShipmentSchema.safeParse({ ...MINIMUM, destinationCountry: '' }).success).toBe(
      false
    )
    expect(createShipmentSchema.safeParse({ ...MINIMUM, originCountry: '' }).success).toBe(false)
  })

  /** The booking that arrives by email is the case this screen exists for. */
  it('does not require a request to attach to', () => {
    expect(createShipmentSchema.safeParse({ ...MINIMUM, rfqReference: '' }).success).toBe(true)
    expect(createShipmentSchema.safeParse({ ...MINIMUM, organizationId: '' }).success).toBe(true)
  })

  it('refuses an organization id that is not one', () => {
    expect(
      createShipmentSchema.safeParse({ ...MINIMUM, organizationId: 'not-a-uuid' }).success
    ).toBe(false)
  })

  it('refuses a date that is not one, rather than storing an invalid instant', () => {
    expect(
      createShipmentSchema.safeParse({ ...MINIMUM, estimatedArrival: 'next Tuesday' }).success
    ).toBe(false)
    // Empty means "not known yet", which is the normal state at booking.
    expect(createShipmentSchema.safeParse({ ...MINIMUM, estimatedArrival: '' }).success).toBe(true)
  })

  it('refuses a mode that is not a real one', () => {
    expect(createShipmentSchema.safeParse({ ...MINIMUM, mode: 'TELEPORT' }).success).toBe(false)
  })
})

describe('updateShipmentSchema', () => {
  const EXISTING = { ...MINIMUM, reference: 'GLEX-SHP-2026-000042', status: 'IN_TRANSIT' as const }

  it('takes the reference and the status the create form has no use for', () => {
    expect(updateShipmentSchema.safeParse(EXISTING).success).toBe(true)
  })

  it('refuses an unknown status rather than coercing it', () => {
    expect(updateShipmentSchema.safeParse({ ...EXISTING, status: 'ARRIVED_MAYBE' }).success).toBe(
      false
    )
  })

  it('needs the reference, since it says which shipment this is', () => {
    expect(updateShipmentSchema.safeParse({ ...EXISTING, reference: '' }).success).toBe(false)
  })
})

describe('shipmentFormSchema', () => {
  /**
   * One form serves both, so its schema is the superset: it checks what every
   * field needs and leaves which fields belong to the operation to the server
   * action, which was always going to be the authority.
   */
  it('accepts what either operation would send', () => {
    expect(shipmentFormSchema.safeParse(MINIMUM).success).toBe(true)
    expect(
      shipmentFormSchema.safeParse({
        ...MINIMUM,
        reference: 'GLEX-SHP-2026-000042',
        status: 'DELAYED',
      }).success
    ).toBe(true)
  })

  it('does not relax the checks that matter', () => {
    expect(shipmentFormSchema.safeParse({ ...MINIMUM, originCountry: '' }).success).toBe(false)
    expect(shipmentFormSchema.safeParse({ ...MINIMUM, estimatedArrival: 'soon' }).success).toBe(
      false
    )
  })
})
