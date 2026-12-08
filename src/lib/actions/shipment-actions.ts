'use server'

import { ShipmentStatus } from '@prisma/client'
import { revalidatePath } from 'next/cache'
import { recordAudit } from '@/lib/audit'
import { requirePermission } from '@/lib/auth-guards'
import { db } from '@/lib/db'
import { nextReference } from '@/lib/references'
import { isJourneyStatus, progressFor } from '@/lib/tracking/types'
import {
  createShipmentSchema,
  updateShipmentSchema,
  type CreateShipmentInput,
  type UpdateShipmentInput,
} from '@/lib/validation/shipment'

/**
 * Raising and maintaining a shipment.
 *
 * Until now a shipment could only be created by the database seed, and only
 * changed by a carrier webhook. Everything needed to pair a GLEX reference
 * with a carrier's own number already existed - the columns, the indexes, the
 * lookup that resolves any of them - and no human could enter one.
 *
 * Standalone, like the direct quotation it usually follows: a booking often
 * arrives by email against no request in the system.
 */

export type ShipmentResult =
  | { ok: true; reference: string }
  | { ok: false; error: 'validation' | 'not_found' | 'server'; fields?: Record<string, string> }

/** Zod issues as a map the form can show against its own fields. */
function fieldErrors(issues: { path: PropertyKey[]; message: string }[]): Record<string, string> {
  const fields: Record<string, string> = {}
  for (const issue of issues) {
    const key = issue.path.join('.')
    if (key) fields[key] = issue.message
  }
  return fields
}

/** An identifier as it will be matched: trimmed, upper-cased, or absent. */
function identifier(value: string | undefined): string | null {
  const trimmed = (value ?? '').trim().toUpperCase()
  return trimmed === '' ? null : trimmed
}

function optionalDate(value: string | undefined): Date | null {
  const trimmed = (value ?? '').trim()
  return trimmed === '' ? null : new Date(trimmed)
}

export async function createShipment(input: CreateShipmentInput): Promise<ShipmentResult> {
  const user = await requirePermission('shipment:write')

  const parsed = createShipmentSchema.safeParse(input)
  if (!parsed.success) {
    return { ok: false, error: 'validation', fields: fieldErrors(parsed.error.issues) }
  }
  const data = parsed.data

  try {
    /**
     * Both links are re-read rather than trusted.
     *
     * A hand-posted payload must not be able to attach a shipment to a deleted
     * company, or to a request that is not ours. A reference that resolves to
     * nothing is dropped rather than refused: the shipment is still worth
     * creating, and an unlinked one is a smaller problem than a booking the
     * desk cannot record at all.
     */
    const organization = data.organizationId
      ? await db.organization.findFirst({
          where: { id: data.organizationId, deletedAt: null },
          select: { id: true },
        })
      : null

    const rfq = data.rfqReference
      ? await db.rFQ.findFirst({
          where: { reference: data.rfqReference.trim(), deletedAt: null },
          select: { id: true },
        })
      : null

    const reference = await db.$transaction(async (tx) => {
      const ref = await nextReference(tx, 'SHP')

      const shipment = await tx.shipment.create({
        data: {
          reference: ref,
          status: ShipmentStatus.BOOKING_CREATED,
          progressPercent: progressFor(ShipmentStatus.BOOKING_CREATED),
          mode: data.mode,
          organizationId: organization?.id ?? null,
          rfqId: rfq?.id ?? null,

          originCountry: data.originCountry,
          originCity: data.originCity || null,
          originPort: data.originPort || null,
          destinationCountry: data.destinationCountry,
          destinationCity: data.destinationCity || null,
          destinationPort: data.destinationPort || null,

          carrier: data.carrier || null,
          carrierTrackingNumber: identifier(data.carrierTrackingNumber),
          containerNumber: identifier(data.containerNumber),
          billOfLading: identifier(data.billOfLading),

          estimatedDeparture: optionalDate(data.estimatedDeparture),
          estimatedArrival: optionalDate(data.estimatedArrival),
          exceptionNote: data.notes || null,

          // Raised by a person, not synced from anywhere yet.
          provider: 'internal',
        },
        select: { id: true },
      })

      /**
       * The booking is itself a milestone.
       *
       * Without it the client's timeline is empty until the carrier's first
       * webhook, which can be days. "Booking created" is true, is ours to
       * state, and gives the tracking page something to show on day one.
       */
      await tx.shipmentEvent.create({
        data: {
          shipmentId: shipment.id,
          status: ShipmentStatus.BOOKING_CREATED,
          title: 'Booking created',
          occurredAt: new Date(),
          source: 'manual',
        },
      })

      await recordAudit(
        {
          actorId: user.id,
          action: 'shipment.created',
          entityType: 'SHIPMENT',
          entityId: shipment.id,
          after: {
            reference: ref,
            mode: data.mode,
            carrier: data.carrier || null,
            carrierTrackingNumber: identifier(data.carrierTrackingNumber),
            organizationId: organization?.id ?? null,
            rfqReference: rfq ? data.rfqReference : null,
          },
        },
        tx
      )

      return ref
    })

    revalidatePath('/admin/shipments')
    return { ok: true, reference }
  } catch (error) {
    console.error('[shipments] createShipment failed:', error)
    return { ok: false, error: 'server' }
  }
}

export async function updateShipment(input: UpdateShipmentInput): Promise<ShipmentResult> {
  const user = await requirePermission('shipment:write')

  const parsed = updateShipmentSchema.safeParse(input)
  if (!parsed.success) {
    return { ok: false, error: 'validation', fields: fieldErrors(parsed.error.issues) }
  }
  const data = parsed.data

  try {
    const existing = await db.shipment.findFirst({
      where: { reference: data.reference, deletedAt: null },
      select: {
        id: true,
        status: true,
        progressPercent: true,
        carrierTrackingNumber: true,
        containerNumber: true,
        billOfLading: true,
      },
    })
    if (!existing) return { ok: false, error: 'not_found' }

    const statusChanged = existing.status !== data.status

    await db.$transaction(async (tx) => {
      await tx.shipment.update({
        where: { id: existing.id },
        data: {
          mode: data.mode,
          status: data.status,
          /**
           * The same rule the webhook follows.
           *
           * DELAYED, EXCEPTION and CANCELLED have no position on the journey,
           * so moving to one keeps the last real position rather than emptying
           * the client's progress bar at the moment they are most worried.
           */
          progressPercent: isJourneyStatus(data.status)
            ? progressFor(data.status)
            : existing.progressPercent,

          originCountry: data.originCountry,
          originCity: data.originCity || null,
          originPort: data.originPort || null,
          destinationCountry: data.destinationCountry,
          destinationCity: data.destinationCity || null,
          destinationPort: data.destinationPort || null,

          carrier: data.carrier || null,
          carrierTrackingNumber: identifier(data.carrierTrackingNumber),
          containerNumber: identifier(data.containerNumber),
          billOfLading: identifier(data.billOfLading),

          estimatedDeparture: optionalDate(data.estimatedDeparture),
          estimatedArrival: optionalDate(data.estimatedArrival),
          exceptionNote: data.notes || null,
        },
      })

      // A status somebody set by hand is a milestone like any other, so the
      // client's timeline reads the same whether it came from a carrier feed
      // or from a phone call somebody wrote down.
      if (statusChanged) {
        await tx.shipmentEvent.create({
          data: {
            shipmentId: existing.id,
            status: data.status,
            title: statusTitle(data.status),
            occurredAt: new Date(),
            source: 'manual',
            isException: !isJourneyStatus(data.status),
          },
        })
      }

      await recordAudit(
        {
          actorId: user.id,
          action: 'shipment.updated',
          entityType: 'SHIPMENT',
          entityId: existing.id,
          before: {
            status: existing.status,
            carrierTrackingNumber: existing.carrierTrackingNumber,
            containerNumber: existing.containerNumber,
            billOfLading: existing.billOfLading,
          },
          after: {
            reference: data.reference,
            status: data.status,
            carrierTrackingNumber: identifier(data.carrierTrackingNumber),
            containerNumber: identifier(data.containerNumber),
            billOfLading: identifier(data.billOfLading),
          },
        },
        tx
      )
    })

    revalidatePath('/admin/shipments')
    revalidatePath(`/admin/shipments/${data.reference}`)
    return { ok: true, reference: data.reference }
  } catch (error) {
    console.error('[shipments] updateShipment failed:', error)
    return { ok: false, error: 'server' }
  }
}

/** A readable milestone title for a status somebody set by hand. */
function statusTitle(status: ShipmentStatus): string {
  return status
    .toLowerCase()
    .split('_')
    .map((word, index) => (index === 0 ? word.charAt(0).toUpperCase() + word.slice(1) : word))
    .join(' ')
}
