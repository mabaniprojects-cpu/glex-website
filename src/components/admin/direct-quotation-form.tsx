'use client'

import { zodResolver } from '@hookform/resolvers/zod'
import { Plus, Trash2 } from 'lucide-react'
import { useTranslations } from 'next-intl'
import * as React from 'react'
import { useFieldArray, useForm, useWatch } from 'react-hook-form'
import { ItemCodeCombobox } from '@/components/admin/item-code-combobox'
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
import { createDirectQuotation } from '@/lib/actions/direct-quotation-actions'
import type { ItemSuggestion } from '@/lib/item-lookup'
import {
  directQuotationSchema,
  INCOTERM_OPTIONS,
  UNIT_OPTIONS,
  type DirectQuotationInput,
} from '@/lib/validation/rfq'

/**
 * Raising a quotation for a client who never sent a request.
 *
 * It asks for the same things the public form does, because the offer needs
 * the same things: who it is for, what they want, and where it is going. The
 * difference is that a member of staff is typing it, so nothing is verified
 * by email and the file goes straight to pricing on save.
 */

export type ClientOption = { id: string; name: string; country: string | null }

export function DirectQuotationForm({ organizations }: { organizations: ClientOption[] }) {
  const t = useTranslations('pricing')
  const rfqT = useTranslations('rfq')
  const v = useTranslations('validation')
  const common = useTranslations('common')
  const admin = useTranslations('admin')
  const units = useTranslations('units')
  const contact = useTranslations('contact')

  const router = useRouter()
  const [formError, setFormError] = React.useState<string | null>(null)
  const [pending, startTransition] = React.useTransition()

  const {
    control,
    register,
    handleSubmit,
    setValue,
    formState: { errors },
  } = useForm<DirectQuotationInput>({
    resolver: zodResolver(directQuotationSchema),
    defaultValues: {
      organizationId: '',
      clientCompany: '',
      clientName: '',
      clientEmail: '',
      clientPhone: '',
      destinationCountry: '',
      destinationCity: '',
      destinationPort: '',
      incoterm: '',
      requiredDeliveryDate: '',
      projectName: '',
      notes: '',
      /**
       * No line to begin with.
       *
       * Whoever is raising this often has the client and the destination but
       * not the list - that is sitting in a supplier's quotation they can
       * only upload once the offer exists. Starting with an empty row invites
       * a placeholder, and a placeholder has to be priced before the offer
       * can be issued. They can add lines here if they know them, or let the
       * supplier's document fill them in on the next screen.
       */
      items: [],
    },
  })

  const { fields, append, remove } = useFieldArray({ control, name: 'items' })

  /**
   * Choosing a suggestion fills only the three fields that identify the item.
   *
   * Quantity belongs to this enquiry and the specification is whatever this
   * client asked for; neither is part of the item's history, and carrying them
   * over would quietly put another client's figures on this offer.
   */
  function fillFromSuggestion(index: number, suggestion: ItemSuggestion) {
    setValue(`items.${index}.itemCode` as const, suggestion.code ?? '', { shouldDirty: true })
    setValue(`items.${index}.name` as const, suggestion.name, {
      shouldDirty: true,
      shouldValidate: true,
    })
    setValue(`items.${index}.unit` as const, suggestion.unit, { shouldDirty: true })
  }

  // Picking a client on file replaces the typed company; the contact fields
  // stay, because the person who telephoned is rarely on the organization.
  const organizationId = useWatch({ control, name: 'organizationId' })
  const chosen = organizations.find((organization) => organization.id === organizationId)

  function onSubmit(values: DirectQuotationInput) {
    setFormError(null)
    startTransition(async () => {
      const result = await createDirectQuotation(values)
      if (result.ok) {
        // Straight into pricing the thing that was just created, which is the
        // only reason anyone filled this in.
        router.push(`/admin/pricing/${result.reference}` as '/admin/pricing')
        return
      }
      setFormError(result.error === 'validation' ? admin('checkFields') : common('errorBody'))
    })
  }

  return (
    <form onSubmit={handleSubmit(onSubmit)} className="mt-8 space-y-10">
      {/* --- Who it is for ------------------------------------------------ */}
      <section aria-labelledby="direct-client-heading">
        <h2 id="direct-client-heading" className="text-xl font-bold">
          {admin('nav.clients')}
        </h2>
        <p className="text-glex-green-800/70 mt-1 text-sm">{t('newClientHint')}</p>

        <div className="mt-5 grid gap-5 sm:grid-cols-2">
          <Field className="sm:col-span-2">
            <FieldLabel>{t('existingClient')}</FieldLabel>
            <FieldSelect {...register('organizationId')}>
              <option value="">{t('newClient')}</option>
              {organizations.map((organization) => (
                <option key={organization.id} value={organization.id}>
                  {organization.name}
                  {organization.country ? ' — ' + organization.country : ''}
                </option>
              ))}
            </FieldSelect>
          </Field>

          {chosen ? null : (
            <Field
              className="sm:col-span-2"
              error={errors.clientCompany ? t('clientRequired') : undefined}
            >
              <FieldLabel>{contact('company')}</FieldLabel>
              <FieldInput autoComplete="organization" {...register('clientCompany')} />
            </Field>
          )}

          <Field>
            <FieldLabel>{contact('fullName')}</FieldLabel>
            <FieldInput autoComplete="name" {...register('clientName')} />
          </Field>

          <Field error={errors.clientEmail ? v('email') : undefined}>
            <FieldLabel>{contact('email')}</FieldLabel>
            <FieldInput type="email" dir="ltr" {...register('clientEmail')} />
            <FieldDescription>{t('clientEmailHint')}</FieldDescription>
          </Field>

          <Field>
            <FieldLabel>{contact('phone')}</FieldLabel>
            <FieldInput type="tel" dir="ltr" {...register('clientPhone')} />
          </Field>
        </div>
      </section>

      {/* --- What they want ----------------------------------------------- */}
      <section aria-labelledby="direct-items-heading">
        <h2 id="direct-items-heading" className="text-xl font-bold">
          {rfqT('items')}
        </h2>
        <p className="text-glex-green-800/70 mt-1 text-sm">{t('itemsHint')}</p>

        {fields.length === 0 ? (
          <p className="border-border-subtle text-foreground-muted mt-4 rounded-xl border border-dashed px-4 py-5 text-sm">
            {t('itemsOptional')}
          </p>
        ) : null}

        <ul className="mt-5 space-y-4">
          {fields.map((field, index) => (
            <li key={field.id} className="border-border-subtle rounded-xl border p-5">
              <div className="grid gap-4 sm:grid-cols-6">
                <Field
                  className="sm:col-span-3"
                  error={errors.items?.[index]?.name ? v('required') : undefined}
                >
                  <FieldLabel required>{rfqT('itemName')}</FieldLabel>
                  <FieldInput {...register(`items.${index}.name` as const)} />
                </Field>

                <Field
                  className="sm:col-span-1"
                  error={errors.items?.[index]?.quantity ? v('required') : undefined}
                >
                  <FieldLabel required>{rfqT('quantity')}</FieldLabel>
                  <FieldInput
                    type="number"
                    step="0.001"
                    min="0"
                    dir="ltr"
                    {...register(`items.${index}.quantity` as const, { valueAsNumber: true })}
                  />
                </Field>

                <Field className="sm:col-span-1">
                  <FieldLabel>{rfqT('unit')}</FieldLabel>
                  <FieldSelect {...register(`items.${index}.unit` as const)}>
                    {UNIT_OPTIONS.map((unit) => (
                      <option key={unit} value={unit}>
                        {units(unit)}
                      </option>
                    ))}
                  </FieldSelect>
                </Field>

                <div className="flex items-end sm:col-span-1">
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    onClick={() => remove(index)}
                    disabled={fields.length === 1}
                    aria-label={rfqT('removeItem')}
                  >
                    <Trash2 className="size-4 text-red-600" aria-hidden="true" />
                  </Button>
                </div>

                <Field className="sm:col-span-2">
                  <FieldLabel>{t('itemCode')}</FieldLabel>
                  <ItemCodeCombobox
                    registration={register(`items.${index}.itemCode` as const)}
                    onSelect={(suggestion) => fillFromSuggestion(index, suggestion)}
                  />
                  <FieldDescription>{t('lookupHint')}</FieldDescription>
                </Field>

                <Field className="sm:col-span-2">
                  <FieldLabel>{rfqT('preferredBrands')}</FieldLabel>
                  <FieldInput {...register(`items.${index}.brand` as const)} />
                </Field>

                <Field className="sm:col-span-4">
                  <FieldLabel>{rfqT('notes')}</FieldLabel>
                  <FieldInput {...register(`items.${index}.specification` as const)} />
                </Field>
              </div>
            </li>
          ))}
        </ul>

        <div className="mt-4">
          <Button
            type="button"
            variant="outline"
            onClick={() =>
              append({
                name: '',
                quantity: 1,
                unit: 'PIECE',
                itemCode: '',
                brand: '',
                specification: '',
              })
            }
          >
            <Plus className="size-4" aria-hidden="true" />
            {rfqT('addItem')}
          </Button>
        </div>
      </section>

      {/* --- Where it is going -------------------------------------------- */}
      <section aria-labelledby="direct-destination-heading">
        <h2 id="direct-destination-heading" className="text-xl font-bold">
          {rfqT('destination')}
        </h2>

        <div className="mt-5 grid gap-5 sm:grid-cols-2">
          <Field error={errors.destinationCountry ? v('required') : undefined}>
            <FieldLabel required>{rfqT('destinationCountry')}</FieldLabel>
            <FieldInput autoComplete="country-name" {...register('destinationCountry')} />
          </Field>

          <Field>
            <FieldLabel>{rfqT('destinationCity')}</FieldLabel>
            <FieldInput {...register('destinationCity')} />
          </Field>

          <Field>
            <FieldLabel>{rfqT('destinationPort')}</FieldLabel>
            <FieldInput {...register('destinationPort')} />
          </Field>

          <Field>
            <FieldLabel>{rfqT('incoterm')}</FieldLabel>
            <FieldSelect {...register('incoterm')}>
              <option value="">{common('optional')}</option>
              {INCOTERM_OPTIONS.map((code) => (
                <option key={code} value={code}>
                  {code}
                </option>
              ))}
            </FieldSelect>
          </Field>

          <Field error={errors.requiredDeliveryDate ? v('invalidDate') : undefined}>
            <FieldLabel>{rfqT('deliveryDate')}</FieldLabel>
            <FieldInput type="date" dir="ltr" {...register('requiredDeliveryDate')} />
          </Field>

          <Field>
            <FieldLabel>{rfqT('projectName')}</FieldLabel>
            <FieldInput {...register('projectName')} />
          </Field>

          <Field className="sm:col-span-2">
            <FieldLabel>{rfqT('notes')}</FieldLabel>
            <FieldTextarea rows={3} {...register('notes')} />
          </Field>
        </div>
      </section>

      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" variant="primary" disabled={pending}>
          {pending ? common('loading') : t('createAndPrice')}
        </Button>
        <p className="text-foreground-muted text-xs">{t('createAndPriceHint')}</p>
      </div>

      {formError ? (
        <p role="alert" className="rounded-lg bg-red-50 p-3 text-sm font-medium text-red-800">
          {formError}
        </p>
      ) : null}
    </form>
  )
}
