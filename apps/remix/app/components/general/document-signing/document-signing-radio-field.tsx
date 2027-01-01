import { useFieldPageCoords } from '@documenso/lib/client-only/hooks/use-field-page-coords';
import { DO_NOT_INVALIDATE_QUERY_ON_MUTATION } from '@documenso/lib/constants/trpc';
import { AppError, AppErrorCode } from '@documenso/lib/errors/app-error';
import type { TRecipientActionAuth } from '@documenso/lib/types/document-auth';
import { ZRadioFieldMeta } from '@documenso/lib/types/field-meta';
import type { FieldWithSignatureAndFieldMeta } from '@documenso/prisma/types/field-with-signature-and-fieldmeta';
import { trpc } from '@documenso/trpc/react';
import type {
  TRemovedSignedFieldWithTokenMutationSchema,
  TSignFieldWithTokenMutationSchema,
} from '@documenso/trpc/server/field-router/schema';
import { Label } from '@documenso/ui/primitives/label';
import { RadioGroup, RadioGroupItem } from '@documenso/ui/primitives/radio-group';
import { useToast } from '@documenso/ui/primitives/use-toast';
import { msg } from '@lingui/core/macro';
import { useLingui } from '@lingui/react';
import { useEffect, useState } from 'react';
import { useRevalidator } from 'react-router';

import { useRequiredDocumentSigningAuthContext } from './document-signing-auth-provider';
import { DocumentSigningFieldContainer } from './document-signing-field-container';
import { DocumentSigningFieldsLoader } from './document-signing-fields';
import { useDocumentSigningRecipientContext } from './document-signing-recipient-provider';

/**
 * Sizes in px. A captioned option is a row a finger can hit: never shorter than the minimum, and
 * taller when the field's own height leaves room.
 */
const MIN_ROW_HEIGHT = 24;
const MIN_CIRCLE_SIZE = 20;
const MAX_CIRCLE_SIZE = 32;

/**
 * Options without a caption sit over captions printed on the page, and the signed PDF draws them at
 * a fixed pitch, so they keep the size they have always had.
 */
const UNCAPTIONED_ROW_HEIGHT = 16;
const UNCAPTIONED_CIRCLE_SIZE = 12;

export type DocumentSigningRadioFieldProps = {
  field: FieldWithSignatureAndFieldMeta;
  onSignField?: (value: TSignFieldWithTokenMutationSchema) => Promise<void> | void;
  onUnsignField?: (value: TRemovedSignedFieldWithTokenMutationSchema) => Promise<void> | void;
};

export const DocumentSigningRadioField = ({ field, onSignField, onUnsignField }: DocumentSigningRadioFieldProps) => {
  const { _ } = useLingui();
  const { toast } = useToast();
  const { revalidate } = useRevalidator();

  const { recipient, targetSigner, isAssistantMode } = useDocumentSigningRecipientContext();

  const parsedFieldMeta = ZRadioFieldMeta.parse(field.fieldMeta);
  const isReadOnly = parsedFieldMeta.readOnly;
  const values = parsedFieldMeta.values?.map((item) => ({
    ...item,
    value: item.value.length > 0 ? item.value : `empty-value-${item.id}`,
  }));
  const checkedItem = values?.find((item) => item.checked);
  const defaultValue = !field.inserted && !!checkedItem ? checkedItem.value : '';

  const [selectedOption, setSelectedOption] = useState(defaultValue);
  const [isSaving, setIsSaving] = useState(false);

  const { height: fieldHeight } = useFieldPageCoords(field);

  const isCaptioned = parsedFieldMeta.values?.some((item) => item.value.length > 0) ?? false;
  const rowHeight = isCaptioned
    ? Math.max(MIN_ROW_HEIGHT, fieldHeight / (values?.length || 1))
    : UNCAPTIONED_ROW_HEIGHT;
  const circleSize = isCaptioned
    ? Math.min(MAX_CIRCLE_SIZE, Math.max(MIN_CIRCLE_SIZE, rowHeight * 0.6))
    : UNCAPTIONED_CIRCLE_SIZE;

  const { executeActionAuthProcedure } = useRequiredDocumentSigningAuthContext();

  const { mutateAsync: signFieldWithToken } = trpc.field.signFieldWithToken.useMutation(
    DO_NOT_INVALIDATE_QUERY_ON_MUTATION,
  );

  const { mutateAsync: removeSignedFieldWithToken } = trpc.field.removeSignedFieldWithToken.useMutation(
    DO_NOT_INVALIDATE_QUERY_ON_MUTATION,
  );

  const shouldAutoSignField =
    !isSaving &&
    ((!field.inserted && selectedOption) ||
      (!field.inserted && defaultValue) ||
      (!field.inserted && parsedFieldMeta.readOnly && defaultValue));

  // Once signed, show what the server holds, never an answer that is still being saved.
  const currentOption = field.inserted ? field.customText : selectedOption;

  const onSign = async (authOptions?: TRecipientActionAuth, option = selectedOption) => {
    if (!option) {
      return;
    }

    setIsSaving(true);

    try {
      const payload: TSignFieldWithTokenMutationSchema = {
        token: recipient.token,
        fieldId: field.id,
        value: option,
        isBase64: true,
        authOptions,
      };

      if (onSignField) {
        await onSignField(payload);
      } else {
        await signFieldWithToken(payload);
      }

      setSelectedOption('');

      await revalidate();
    } catch (err) {
      const error = AppError.parseError(err);

      setSelectedOption('');

      if (error.code === AppErrorCode.UNAUTHORIZED) {
        throw error;
      }

      console.error(err);

      toast({
        title: _(msg`Error`),
        description: isAssistantMode
          ? _(msg`An error occurred while signing as assistant.`)
          : _(msg`An error occurred while signing the document.`),
        variant: 'destructive',
      });
    } finally {
      setIsSaving(false);
    }
  };

  const onRemove = async () => {
    setIsSaving(true);

    try {
      const payload: TRemovedSignedFieldWithTokenMutationSchema = {
        token: recipient.token,
        fieldId: field.id,
      };

      if (onUnsignField) {
        await onUnsignField(payload);
      } else {
        await removeSignedFieldWithToken(payload);
      }

      setSelectedOption('');

      await revalidate();
    } catch (err) {
      console.error(err);

      toast({
        title: _(msg`Error`),
        description: _(msg`An error occurred while removing the selection.`),
        variant: 'destructive',
      });
    } finally {
      setIsSaving(false);
    }
  };

  const handleSelectItem = (option: string) => {
    if (isSaving) {
      return;
    }

    if (!field.inserted) {
      setSelectedOption(option);
      return;
    }

    void executeActionAuthProcedure({
      onReauthFormSubmit: async (authOptions) => await onSign(authOptions, option),
      actionTarget: field.type,
    });
  };

  // An optional answer can be taken back by tapping it again.
  const handleClickItem = (option: string) => {
    if (isSaving || !field.inserted || parsedFieldMeta.required || option !== field.customText) {
      return;
    }

    void onRemove();
  };

  useEffect(() => {
    if (shouldAutoSignField) {
      void executeActionAuthProcedure({
        onReauthFormSubmit: async (authOptions) => await onSign(authOptions),
        actionTarget: field.type,
      });
    }
  }, [selectedOption, field]);

  return (
    <DocumentSigningFieldContainer field={field} onSign={onSign} onRemove={onRemove} type="Radio">
      <RadioGroup value={currentOption} onValueChange={handleSelectItem} className="z-10 gap-0">
        {values?.map((item) => (
          <Label
            key={item.id}
            htmlFor={`option-${field.id}-${item.id}`}
            className="flex cursor-pointer items-center gap-2 font-normal text-gray-900 text-sm"
            style={{ minHeight: rowHeight }}
          >
            <RadioGroupItem
              className="shrink-0 border-2 border-gray-900 bg-white [&>span]:h-full [&_svg]:h-3/5 [&_svg]:w-3/5 [&_svg]:fill-gray-900 [&_svg]:text-gray-900"
              style={{ height: circleSize, width: circleSize }}
              value={item.value}
              id={`option-${field.id}-${item.id}`}
              disabled={isReadOnly}
              onClick={() => handleClickItem(item.value)}
            />
            {!item.value.includes('empty-value-') && item.value}
          </Label>
        ))}
      </RadioGroup>

      {isSaving && (
        <div className="absolute inset-0 z-20">
          <DocumentSigningFieldsLoader />
        </div>
      )}
    </DocumentSigningFieldContainer>
  );
};
