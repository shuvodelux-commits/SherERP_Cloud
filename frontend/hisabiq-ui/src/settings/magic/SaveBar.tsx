import { useEffect, useRef } from "react";
import { RotateCcw, Save } from "lucide-react";
import { Button } from "../../components/Button";
import { useActionFeedback } from "../../hooks/useActionFeedback";

type SaveBarProps = {
  dirty: boolean;
  saving: boolean;
  error?: string;
  status?: string;
  dirtyLabel?: string;
  onSave: () => void | Promise<void>;
  onDiscard: () => void;
  onRestore?: () => void;
  restoreLabel?: string;
  restoreDisabled?: boolean;
  saveLabel?: string;
  savedLabel?: string;
  saveDisabled?: boolean;
  readOnly?: boolean;
};

/**
 * Live-data adaptation of the Magic Patterns Settings SaveBar.
 * Keep mutations and confirmation in the existing tenant Settings form.
 */
export function SaveBar({
  dirty,
  saving,
  error,
  status,
  dirtyLabel = "Unsaved changes",
  onSave,
  onDiscard,
  onRestore,
  restoreLabel = "Restore defaults",
  restoreDisabled,
  saveLabel = "Save",
  savedLabel = "Saved",
  saveDisabled,
  readOnly,
}: SaveBarProps) {
  const {
    state: feedbackState,
    run: runFeedback,
    reset: resetFeedback,
    startWorking,
    triggerSuccess,
    triggerError,
  } = useActionFeedback();
  const prevSavingRef = useRef(saving);
  const prevDirtyRef = useRef(dirty);
  const saveClickedRef = useRef(false);

  useEffect(() => {
    const wasSaving = prevSavingRef.current;
    const wasDirty = prevDirtyRef.current;
    prevSavingRef.current = saving;
    prevDirtyRef.current = dirty;

    if (!wasSaving && saving) {
      startWorking();
      return;
    }

    if (wasSaving && !saving) {
      saveClickedRef.current = false;
      if (error) triggerError();
      else triggerSuccess();
      return;
    }

    if (saveClickedRef.current && !saving && wasDirty && !dirty) {
      saveClickedRef.current = false;
      if (error) triggerError();
      else triggerSuccess();
      return;
    }

    if (dirty && (feedbackState === "success" || feedbackState === "returning")) {
      resetFeedback();
    }
  }, [dirty, error, feedbackState, resetFeedback, saving, startWorking, triggerError, triggerSuccess]);

  const handleSaveClick = () => {
    saveClickedRef.current = true;
    const result = onSave();
    if (result && typeof (result as Promise<unknown>).then === "function") {
      void runFeedback(async () => {
        await result;
      })
        .catch(() => {
          // Caller owns error presentation; feedback hook already sets error state.
        })
        .finally(() => {
          saveClickedRef.current = false;
        });
    }
  };

  const buttonFeedbackState = saving ? "working" : feedbackState;

  return (
    <div className="sticky bottom-3 z-10 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-ink-100 bg-card p-3 shadow-pop">
      <p role="status" aria-live="polite" className={`min-w-0 text-xs ${error ? "text-danger" : dirty ? "font-medium text-warning" : "text-ink-500"}`}>
        {error || (dirty ? dirtyLabel : status)}
      </p>
      {!readOnly && (
        <div className="flex flex-wrap gap-2">
          {onRestore && (
            <Button type="button" variant="ghost" size="sm" disabled={saving || restoreDisabled} onClick={onRestore}>
              <RotateCcw className="size-4" aria-hidden="true" />
              {restoreLabel}
            </Button>
          )}
          <Button type="button" variant="outline" size="sm" disabled={!dirty || saving} onClick={onDiscard}>
            Discard
          </Button>
          <Button
            type="button"
            size="sm"
            disabled={!dirty || saving || saveDisabled}
            onClick={handleSaveClick}
            feedbackState={buttonFeedbackState}
            workingLabel="Saving…"
            successLabel={savedLabel}
            errorLabel="Retry"
            className="min-w-[104px]"
          >
            <Save className="size-4" aria-hidden="true" />
            {saveLabel}
          </Button>
        </div>
      )}
    </div>
  );
}
