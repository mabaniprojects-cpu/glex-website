'use client'

import { zodResolver } from '@hookform/resolvers/zod'
import { ShipmentMode, ShipmentStatus } from '@prisma/client'
import { useTranslations } from 'next-intl'
import * as React from 'react'
import { useForm } from 'react-hook-form'
import { Button } from '@/components/ui/button'
import {
  Field,
  FieldDescription,
  FieldInput,
  FieldLabel,
  FieldSelect,
  FieldTextarea,
} from '@/components/ui/field'
import { useRouter } from '@/i18n/navigation'
import { createShipment, updateShipment } from '@/lib/actions/shipment-actions'
import {
  shipmentFormSchema,
  type ShipmentFormValues,
  type UpdateShipmentInput,
} from '@/lib/validation/shipment'

/**
 * Raising a shipment, and keeping it up to date afterwards.
 *
 * One form for both because they ask for the same things, and because the
 * second use is the one that matters: a shipment is created the day the
 * booking is confirmed, and the bill of lading, the container and the
 * carrier's tracking number arrive days later. A screen that could only
 * create would leave those three permanently empty, which is how they came to
 * be unfillable in the first place.
 *
 * Every carrier identifier is optional. Requiring one up front would push
 * somebody to invent it, and an invented tracking number is worse than a
 * blank one: it resolves for a client and shows them somebody else's cargo.
 */

export type ShipmentClientOption = { id: string; name: string }

type Mode = 'create' | 'edit'

export function ShipmentForm({
  organizations,
  shipment,
}: {
  organizations: ShipmentClientOption[]
  /** Absent when raising a new one. */
  shipment?: UpdateShipmentInput & { organizationId: string | null }
}) {
  const t = useTranslations('shipments')
  const common = useTranslations('common')
  const admin = useTranslations('admin')
  // The statuses and modes are already written for the client's tracking
  // page; the desk should read the same words the client does.
  const tracking = useTranslations('tracking')

  const mode: Mode = shipment ? 'edit' : 'create'
  const router = useRouter()
  const [formError, setFormError] = React.useState<string | null>(null)
  const [saved, setSaved] = React.useState(false)
  const [pending, startTransition] = React.useTransition()

  const {
    register,
    handleSubmit,
    reset,
    formState: { errors },
  } = useForm<ShipmentFormValues>({
    resolver: zodResolver(shipmentFormSchema),
    defaultValues: shipment
      ? { ...shipment, organizationId: shipment.organizationId ?? '', rfqReference: '' }
      : {
          mode: ShipmentMode.OCEAN,
          organizationId: '',
          rfqReference: '',
          originCountry: 'Saudi Arabia',
          originCity: '',
          originPort: '',
          destinationCountry: '',
          destinationCity: '',
          destinationPort: '',
          carrier: '',
          carrierTrackingNumber: '',
          containerNumber: '',
          billOfLading: '',
          estimatedDeparture: '',
          estimatedArrival: '',
          notes: '',
        },
  })

  /**
   * Re-seed the inputs when the saved record moves.
   *
   * `defaultValues` is captured once on mount, so a refresh after saving
   * never reached the inputs: the desk typed "cmau7781234", the server stored
   * "CMAU7781234", and the screen kept showing the typed one. Harmless for
   * case, but it meant the screen stopped being evidence of what was saved.
   *
   * `reset` rather than remounting the whole form on a key, because a
   * remount would also throw away the "Saved" confirmation the desk has just
   * earned — and clicking Save to be met with silence is its own bug.
   *
   * Serialised as the dependency: the prop is a fresh object on every render
   * of the page, so comparing identity would reset the form mid-typing.
   */
  const seeded = shipment ? JSON.stringify(shipment) : null
  React.useEffect(() => {
    if (!seeded) return
    const values = JSON.parse(seeded) as UpdateShipmentInput & { organizationId: string | null }
    reset({ ...values, organizationId: values.organizationId ?? '', rfqReference: '' })
  }, [seeded, reset])

  /**
   * The screen validated every field; the action decides which ones belong to
   * the operation. The reference and status come from the record rather than
   * from the payload, so a hand-edited form cannot rename a shipment.
   */
  function onSubmit(values: ShipmentFormValues) {
    setFormError(null)
    setSaved(false)
    startTransition(async () => {
      const result = shipment
        ? await updateShipment({
            ...values,
            reference: shipment.reference,
            status: values.status ?? shipment.status,
          })
        : await createShipment(values)

      if (result.ok) {
        if (mode === 'create') {
          // Straight to the shipment that was just raised, which is where the
          // carrier's numbers get added as they arrive.
          router.push(`/admin/shipments/${result.reference}` as '/admin/shipments')
          return
        }
        setSaved(true)
        router.refresh()
        return
      }
      setFormError(result.error === 'validation' ? admin('checkFields') : common('errorBody'))
    })
  }

  return (
    <form onSubmit={handleSubmit(onSubmit)} className="mt-8 space-y-10">
      <section aria-labelledby="shipment-route-heading">
        <h2 id="shipment-route-heading" className="text-xl font-bold">
          {t('routeHeading')}
        </h2>

        <div className="mt-5 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          <Field>
            <FieldLabel required>{t('mode')}</FieldLabel>
            <FieldSelect {...register('mode')}>
              {Object.values(ShipmentMode).map((value) => (
                <option key={value} value={value}>
                  {tracking(`mode_${value}` as 'mode_OCEAN')}
                </option>
              ))}
            </FieldSelect>
          </Field>

          {mode === 'edit' ? (
            <Field>
              <FieldLabel required>{t('status')}</FieldLabel>
              <FieldSelect {...register('status')}>
                {Object.values(ShipmentStatus).map((value) => (
                  <option key={value} value={value}>
                    {tracking(`status.${value}` as 'status.DELIVERED')}
                  </option>
                ))}
              </FieldSelect>
              <FieldDescription>{t('statusHint')}</FieldDescription>
            </Field>
          ) : (
            <Field>
              <FieldLabel>{admin('nav.clients')}</FieldLabel>
              <FieldSelect {...register('organizationId')}>
                <option value="">{t('noClient')}</option>
                {organizations.map((organization) => (
                  <option key={organization.id} value={organization.id}>
                    {organization.name}
                  </option>
                ))}
              </FieldSelect>
            </Field>
          )}

          {mode === 'edit' ? null : (
            <Field>
              <FieldLabel>{t('rfqReference')}</FieldLabel>
              <FieldInput {...register('rfqReference')} dir="ltr" />
              <FieldDescription>{t('rfqReferenceHint')}</FieldDescription>
            </Field>
          )}
        </div>

        <div className="mt-4 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          <Field error={errors.originCountry ? common('required') : undefined}>
            <FieldLabel required>{t('originCountry')}</FieldLabel>
            <FieldInput {...register('originCountry')} />
          </Field>
          <Field>
            <FieldLabel>{t('originCity')}</FieldLabel>
            <FieldInput {...register('originCity')} />
          </Field>
          <Field>
            <FieldLabel>{t('originPort')}</FieldLabel>
            <FieldInput {...register('originPort')} />
          </Field>
          <Field error={errors.destinationCountry ? common('required') : undefined}>
            <FieldLabel required>{t('destinationCountry')}</FieldLabel>
            <FieldInput {...register('destinationCountry')} />
          </Field>
          <Field>
            <FieldLabel>{t('destinationCity')}</FieldLabel>
            <FieldInput {...register('destinationCity')} />
          </Field>
          <Field>
            <FieldLabel>{t('destinationPort')}</FieldLabel>
            <FieldInput {...register('destinationPort')} />
          </Field>
        </div>
      </section>

      {/* --- The carrier's own numbers ------------------------------------ */}
      <section aria-labelledby="shipment-carrier-heading">
        <h2 id="shipment-carrier-heading" className="text-xl font-bold">
          {t('carrierHeading')}
        </h2>
        <p className="text-glex-green-800/70 mt-1 text-sm">{t('carrierHint')}</p>

        <div className="mt-5 grid gap-4 sm:grid-cols-2">
          <Field>
            <FieldLabel>{t('carrier')}</FieldLabel>
            <FieldInput {...register('carrier')} />
          </Field>
          <Field>
            <FieldLabel>{t('carrierTrackingNumber')}</FieldLabel>
            <FieldInput {...register('carrierTrackingNumber')} dir="ltr" />
            <FieldDescription>{t('carrierTrackingNumberHint')}</FieldDescription>
          </Field>
          <Field>
            <FieldLabel>{t('containerNumber')}</FieldLabel>
            <FieldInput {...register('containerNumber')} dir="ltr" />
          </Field>
          <Field>
            <FieldLabel>{t('billOfLading')}</FieldLabel>
            <FieldInput {...register('billOfLading')} dir="ltr" />
          </Field>
          <Field>
            <FieldLabel>{t('estimatedDeparture')}</FieldLabel>
            <FieldInput type="date" {...register('estimatedDeparture')} />
          </Field>
          <Field>
            <FieldLabel>{t('estimatedArrival')}</FieldLabel>
            <FieldInput type="date" {...register('estimatedArrival')} />
          </Field>
        </div>

        <div className="mt-4">
          <Field>
            <FieldLabel>{t('notes')}</FieldLabel>
            <FieldTextarea rows={3} {...register('notes')} />
            <FieldDescription>{t('notesHint')}</FieldDescription>
          </Field>
        </div>
      </section>

      {formError ? (
        <p role="alert" className="text-sm font-medium text-red-700">
          {formError}
        </p>
      ) : null}

      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" disabled={pending}>
          {pending ? common('loading') : mode === 'edit' ? common('save') : t('create')}
        </Button>
        {saved ? (
          <span role="status" className="text-glex-green-700 text-sm font-medium">
            {t('saved')}
          </span>
        ) : null}
      </div>
    </form>
  )
}
