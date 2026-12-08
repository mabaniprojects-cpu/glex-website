import { ShipmentMode, ShipmentStatus } from '@prisma/client'
import { z } from 'zod'

/**
 * Raising and maintaining a shipment from the desk.
 *
 * Standalone, like the direct quotation it usually follows: a booking often
 * arrives by email against no request in the system, and waiting for an RFQ
 * to exist before a shipment can be tracked would mean the tracking page has
 * nothing to show for the bookings that matter most.
 *
 * The carrier's own identifiers are all optional, and deliberately so. A
 * shipment is created the day the booking is confirmed; the bill of lading,
 * the container and the carrier's tracking number arrive days later. Requiring
 * them up front would push somebody to invent one, which is the mistake the
 * quotation builder has already taught us.
 */

const optionalText = (max: number) => z.string().trim().max(max).optional().or(z.literal(''))

/** An identifier a carrier or client may quote back. Upper-cased on save. */
const identifier = z.string().trim().max(100).optional().or(z.literal(''))

/** A date the desk typed, or nothing. Empty string is "not known yet". */
const optionalDate = z
  .string()
  .trim()
  .optional()
  .or(z.literal(''))
  .refine((value) => !value || !Number.isNaN(Date.parse(value)), { message: 'invalidDate' })

const shipmentCore = z.object({
  mode: z.nativeEnum(ShipmentMode),

  originCountry: z.string().trim().min(2).max(80),
  originCity: optionalText(80),
  originPort: optionalText(120),
  destinationCountry: z.string().trim().min(2).max(80),
  destinationCity: optionalText(80),
  destinationPort: optionalText(120),

  carrier: optionalText(120),
  /**
   * The carrier's own tracking number.
   *
   * The whole point of the pairing: GLEX issues its own reference so a client
   * has one number for the life of the order, and this records the number the
   * carrier knows it by. Tracking resolves either to the same shipment, and
   * the webhook now matches on it too.
   */
  carrierTrackingNumber: identifier,
  containerNumber: identifier,
  billOfLading: identifier,

  estimatedDeparture: optionalDate,
  estimatedArrival: optionalDate,

  /**
   * No incoterm here.
   *
   * A shipment is the physical movement; the incoterm is a term of the offer
   * that caused it, and it already lives on the quotation. Copying it onto
   * the shipment would create a second place for it to be right, and one of
   * the two would go stale.
   */
  notes: optionalText(2000),
})

export const createShipmentSchema = shipmentCore.extend({
  /** An existing client organization, or "" when the booking has no account yet. */
  organizationId: z.union([z.string().uuid(), z.literal('')]).optional(),
  /**
   * The request this shipment fulfils, by reference, when there is one.
   *
   * Optional on purpose: the booking that arrives by email has no RFQ, and
   * that is the case this screen exists for. Where a reference is given it is
   * resolved and checked, never trusted as an id.
   */
  rfqReference: z.string().trim().max(40).optional().or(z.literal('')),
})

export const updateShipmentSchema = shipmentCore.extend({
  reference: z.string().trim().min(3).max(40),
  /**
   * Moving the shipment by hand.
   *
   * Carrier webhooks move it on their own, but not every carrier sends one,
   * and somebody has to be able to say "it sailed" when the only notice was a
   * phone call. A manual change writes an event like any other, so the client
   * sees the same timeline either way.
   */
  status: z.nativeEnum(ShipmentStatus),
})

/**
 * What the screen validates, which is the superset of both.
 *
 * One form raises a shipment and maintains it, and the two differ by a few
 * fields: a new one takes a client and an optional request reference, an
 * existing one takes its own reference and a status. Feeding two schemas to
 * one resolver fights the form library's typing for no benefit, so the screen
 * checks what every field needs and the SERVER checks which fields belong to
 * the operation. The authority was always going to be the action - a form
 * schema is a convenience for the person typing.
 */
export const shipmentFormSchema = shipmentCore.extend({
  organizationId: z.union([z.string().uuid(), z.literal('')]).optional(),
  rfqReference: z.string().trim().max(40).optional().or(z.literal('')),
  reference: z.string().trim().max(40).optional().or(z.literal('')),
  status: z.nativeEnum(ShipmentStatus).optional(),
})

export type CreateShipmentInput = z.infer<typeof createShipmentSchema>
export type UpdateShipmentInput = z.infer<typeof updateShipmentSchema>
export type ShipmentFormValues = z.infer<typeof shipmentFormSchema>
