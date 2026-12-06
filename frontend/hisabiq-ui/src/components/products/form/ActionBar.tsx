import { Button } from '../../Button';
import type { ActionFeedbackState } from '../../../hooks/useActionFeedback';
import { useActionBarDocking } from '../../../hooks/useActionBarDocking';
import { useFormCopy } from '../../../hooks/useFormCopy';

type ActionBarProps = {
  isEdit: boolean;
  errorCount: number;
  onCancel: () => void;
  saveFeedbackState?: ActionFeedbackState;
};

/** The only Save/Cancel on the page. Sticky to the viewport, but flows when a keyboard or short screen needs the room. */
export function ActionBar({ isEdit, errorCount, onCancel, saveFeedbackState }: ActionBarProps) {
  const { t } = useFormCopy();
  const docked = useActionBarDocking();
  return (
    <div
      data-docked={docked}
      className={
        (docked ? 'sticky bottom-0 ' : 'relative ') +
        'z-30 bg-card px-4 pt-3 md:rounded-b-xl md:px-6'
      }
      style={{ paddingBottom: docked ? 'max(0.75rem, env(safe-area-inset-bottom))' : '0.75rem' }}
    >
      <div className="flex flex-col gap-2 md:flex-row md:items-center md:justify-end md:gap-4">
        {errorCount > 0 && (
          <p aria-live="polite" className="text-[13px] font-medium text-danger md:flex-1">
            {t(`${errorCount} ${errorCount === 1 ? 'thing needs' : 'things need'} fixing before saving.`, `সংরক্ষণের আগে ${errorCount}টি ঠিক করুন।`)}
          </p>
        )}
        <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,2fr)] gap-2 md:flex md:shrink-0">
          <Button type="button" variant="outline" onClick={onCancel} className="h-9 whitespace-nowrap px-4 text-[14px] md:h-[var(--ctl-h)] md:px-5 md:text-sm">
            {t('Cancel', 'বাতিল')}
          </Button>
          <Button
            type="submit"
            feedbackState={saveFeedbackState}
            workingLabel={t('Saving…', 'সংরক্ষণ হচ্ছে…')}
            successLabel={t('Saved', 'সংরক্ষিত')}
            errorLabel={t('Retry', 'আবার চেষ্টা করুন')}
            className="h-9 whitespace-nowrap px-4 text-[14px] font-semibold md:h-[var(--ctl-h)] md:min-w-[148px] md:text-sm"
          >
            {isEdit ? t('Save changes', 'পরিবর্তন সংরক্ষণ') : t('Save product', 'পণ্য সংরক্ষণ')}
          </Button>
        </div>
      </div>
    </div>
  );
}
