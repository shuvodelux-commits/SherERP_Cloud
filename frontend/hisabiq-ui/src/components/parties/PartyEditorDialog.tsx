import React, { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Link } from 'react-router-dom';
import { Camera, Crown, Trash2 } from 'lucide-react';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '../Dialog';
import { Button } from '../Button';
import { useActionFeedback } from '../../hooks/useActionFeedback';
import { Input } from '../Input';
import { AppSelect } from '../AppSelect';
import { AppDatePicker } from '../AppDateRangePicker';
import { PartyAvatar } from '../PartyAvatar';
import { businessToday } from '../../utils/dateRange';
import { useUiCopy } from '../../i18n/useUiCopy';
import { partyRoleLabel, partyOpeningDirectionLabel } from '../../i18n/partyCopy';
import { openingDirectionLabels, defaultOpeningSide } from './PartyOpeningDialog';
import { partyRoles } from '../../data/parties';
import {
  compressPartyPhotoFile,
  sanitizePartyPhotoDataUrl,
} from '../../utils/partyPhotoUpload';
import {
  getHydratedSherErpSettings,
  isSherErpLiveModeActive,
  subscribeSherErpSettings,
} from '../../integration/shererp-live-store.ts';
import type { Party, PartyRole } from '../../types/erp';
import type { PartyDraft, PartyOpeningPayload, PartySourceRecord } from '../../types/partyLedger';

type Props = {
  open: boolean;
  party?: Party | null;
  onClose: () => void;
  existingOpenings?: PartySourceRecord[];
  onSave: (party: PartyDraft, openings:Omit<PartyOpeningPayload,'partyId'>[]) => void | Promise<void>;
  defaultRole?: PartyRole;
  initialName?: string;
};

const fresh = (party?: Party | null, initialName='', defaultRole:PartyRole='Customer'):PartyDraft => ({
  id:party?.id, name:party?.name??initialName,nameBn:party?.nameBn??'',
  phone:party?.phone??'',area:party?.area??'',roles:[...(party?.roles??[defaultRole])],
  avatarColor:party?.avatarColor??'#0D7C74',
  image:sanitizePartyPhotoDataUrl(party?.image) || undefined
});

type OpeningDraft={amount:string;side:'debit'|'credit';date:string};
export function PartyEditorDialog({open,party,existingOpenings=[],onClose,onSave,defaultRole='Customer',initialName=''}:Props) {
  const {text,language,showHelper}=useUiCopy();
  const roleLabel=(role:PartyRole)=>partyRoleLabel(role,language);
  const directionLabel=(label:string)=>partyOpeningDirectionLabel(label,language);
  const liveSettings = useSyncExternalStore(subscribeSherErpSettings, getHydratedSherErpSettings);
  const liveMode = isSherErpLiveModeActive();
  const partyPhotosUnlocked = !liveMode || Boolean(liveSettings?.partyPhotosUnlocked);
  const photoInputRef = useRef<HTMLInputElement | null>(null);
  const [draft,setDraft]=useState<PartyDraft>(()=>fresh(party,initialName,defaultRole));
  const [error,setError]=useState('');
  const [photoBusy, setPhotoBusy] = useState(false);
  const [photoError, setPhotoError] = useState('');
  const [openings,setOpenings]=useState<Partial<Record<PartyRole,OpeningDraft>>>({});
  const {
    state: saveFeedbackState,
    run: runSaveFeedback,
    reset: resetSaveFeedback,
    triggerSuccess: triggerSaveSuccess,
    triggerError: triggerSaveError,
  } = useActionFeedback();
  const existing=(role:PartyRole)=>existingOpenings.find(row=>row.relationship===role);
  const initial=(role:PartyRole):OpeningDraft=>{
    const row=existing(role);
    return {amount:row?String(row.debit||row.credit):'',
      side:row?.credit?'credit':row?.debit?'debit':defaultOpeningSide(role),
      date:row?.date??businessToday()};
  };
  const opening=(role:PartyRole)=>openings[role]??initial(role);
  const changeOpening=(role:PartyRole,patch:Partial<OpeningDraft>)=>setOpenings(prev=>({
    ...prev,[role]:{...opening(role),...patch}
  }));
  useEffect(()=>{if(open){setDraft({...fresh(party,initialName,defaultRole),roles:party?.roles??[defaultRole]});setOpenings({});setError('');setPhotoError('');setPhotoBusy(false);resetSaveFeedback();}},[open,party,defaultRole,initialName,resetSaveFeedback]);
  const update=(patch:Partial<PartyDraft>)=>setDraft(current=>({...current,...patch}));
  const handlePhotoSelect = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    if (!partyPhotosUnlocked) {
      setPhotoError(
        text(
          'Party profile pictures require a Premium plan (Pro/Plus).',
          'পার্টির প্রোফাইল ছবি যুক্ত করতে প্রিমিয়াম প্ল্যান (Pro/Plus) প্রয়োজন।',
        ),
      );
      return;
    }
    setPhotoBusy(true);
    setPhotoError('');
    try {
      const compressed = await compressPartyPhotoFile(file);
      update({ image: compressed });
    } catch (err) {
      setPhotoError(
        err instanceof Error
          ? err.message
          : text('Could not process this image.', 'ছবিটি প্রসেস করা যায়নি।'),
      );
    } finally {
      setPhotoBusy(false);
    }
  };
  const toggleRole=(role:PartyRole,checked:boolean)=>update({
    roles:checked
      ? partyRoles.filter(item=>item===role || draft.roles.includes(item))
      : draft.roles.filter(item=>item!==role)
  });
  const submit=(event:React.FormEvent)=>{
    event.preventDefault();
    try {
      const changes:Omit<PartyOpeningPayload,'partyId'>[]=[];
      for(const role of draft.roles){
        const entry=opening(role);
        const original=existing(role);
        if(!entry.amount.trim())continue;
        const amount=Number(entry.amount);
        if(!Number.isFinite(amount))throw new Error(text('Enter a valid opening amount for ','শুরুর জেরের সঠিক টাকার পরিমাণ লিখুন: ')+roleLabel(role));
        const unchanged=!!original&&amount===(original.debit||original.credit)
          &&entry.side===(original.credit?'credit':'debit')&&entry.date===original.date;
        if(!unchanged&&(amount>0||original))changes.push({
          relationship:role,amount,side:entry.side,date:entry.date
        });
      }
      const result = onSave(draft,changes);
      if (result && typeof (result as Promise<unknown>).then === 'function') {
        void runSaveFeedback(async () => {
          await result;
          setError('');
          onClose();
        }).catch((err) => {
          setError(err instanceof Error?err.message:text('Cannot save party.','পার্টির তথ্য রাখা যায়নি।'));
        });
        return;
      }
      triggerSaveSuccess();
      setError('');onClose();
    }
    catch(err){triggerSaveError();setError(err instanceof Error?err.message:text('Cannot save party.','পার্টির তথ্য রাখা যায়নি।'));}
  };
  return <Dialog open={open} onOpenChange={value=>!value&&onClose()}>
    <DialogContent role="dialog" aria-modal="true" aria-label={party?text("Edit party","পার্টির তথ্য বদলান"):text("Add party","নতুন পার্টি যোগ করুন")} className="max-h-[92vh] overflow-y-auto sm:max-w-xl">
      <DialogHeader>
        <DialogTitle>{party?text('Edit party','পার্টির তথ্য বদলান'):text('Add party','নতুন পার্টি যোগ করুন')} {showHelper&&<span className="font-bn text-sm font-normal text-ink-500">পার্টি তথ্য</span>}</DialogTitle>
        <DialogDescription>{text('One person can be a customer, supplier, or hold multiple roles.','একই ব্যক্তি ক্রেতা, সরবরাহকারী বা একাধিক ভূমিকায় থাকতে পারেন।')}</DialogDescription>
      </DialogHeader>
      <form onSubmit={submit} className="space-y-4" aria-label={text("Party profile form","পার্টির তথ্য ফরম")}>
        <div className="flex flex-wrap items-center gap-3 rounded-lg border border-border bg-ink-50/40 p-3">
          <PartyAvatar
            name={draft.name || text('Party', 'পার্টি')}
            color={draft.avatarColor}
            image={draft.image}
            size={48}
          />
          <div className="min-w-0 flex-1 space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <p className="text-xs font-semibold text-ink">
                {text('Profile photo', 'প্রোফাইল ছবি')}
              </p>
              {!partyPhotosUnlocked && (
                <span
                  data-testid="party-photo-premium-badge"
                  className="inline-flex items-center gap-1 rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-semibold text-amber-800 dark:bg-amber-950/60 dark:text-amber-300"
                >
                  <Crown className="size-3" /> {text('Premium', 'প্রিমিয়াম')}
                </span>
              )}
            </div>
            <p className="text-[11px] text-ink-500">
              {partyPhotosUnlocked
                ? text(
                    'JPEG, PNG or WebP — auto-resized to 256×256 (max 96 KB).',
                    'JPEG, PNG বা WebP — স্বয়ংক্রিয়ভাবে ২৫৬×২৫৬ সাইজে সংরক্ষিত হবে।',
                  )
                : text(
                    'Upgrade to Pro or Plus plan to upload party profile pictures.',
                    'পার্টির প্রোফাইল ছবি আপলোড করতে Pro বা Plus প্ল্যানে আপগ্রেড করুন।',
                  )}
            </p>
            {!partyPhotosUnlocked && (
              <Link
                to="/app/subscription"
                onClick={onClose}
                className="inline-flex items-center gap-1 text-[11px] font-medium text-teal-700 underline-offset-2 hover:underline dark:text-teal-400"
              >
                {text('See Premium plans', 'প্রিমিয়াম প্ল্যান দেখুন')}
              </Link>
            )}
            {photoError && (
              <p role="alert" className="text-[11px] text-danger">
                {photoError}
              </p>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <input
              ref={photoInputRef}
              type="file"
              accept="image/jpeg,image/png,image/webp"
              data-testid="party-photo-input"
              aria-label={text('Upload party photo', 'পার্টির ছবি আপলোড করুন')}
              disabled={!partyPhotosUnlocked || photoBusy}
              className="sr-only"
              onChange={(event) => { void handlePhotoSelect(event); }}
            />
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={!partyPhotosUnlocked || photoBusy}
              onClick={() => photoInputRef.current?.click()}
            >
              <Camera className="size-3.5" />
              {photoBusy
                ? text('Processing…', 'প্রসেস হচ্ছে…')
                : draft.image
                  ? text('Change', 'বদলান')
                  : text('Upload', 'আপলোড')}
            </Button>
            {draft.image && (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                data-testid="party-photo-remove-btn"
                disabled={photoBusy}
                onClick={() => {
                  setPhotoError('');
                  update({ image: '' });
                }}
              >
                <Trash2 className="size-3.5" />
                {text('Remove', 'মুছুন')}
              </Button>
            )}
          </div>
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="space-y-1 text-xs font-medium text-ink-700">{text('Party name','পার্টির নাম')} *
            <Input aria-label={text('Party name','পার্টির নাম')} value={draft.name} required onChange={event=>update({name:event.target.value})}/>
          </label>
          <label className="space-y-1 text-xs font-medium text-ink-700">{text('Bangla name','বাংলা নাম')}
            <Input aria-label={text('Bangla name','বাংলা নাম')} value={draft.nameBn??''} onChange={event=>update({nameBn:event.target.value})}/>
          </label>
          <label className="space-y-1 text-xs font-medium text-ink-700">{text('Phone','ফোন')}
            <Input aria-label={text('Phone','ফোন')} type="tel" value={draft.phone} onChange={event=>update({phone:event.target.value})}/>
          </label>
          <label className="space-y-1 text-xs font-medium text-ink-700">{text('Area / address','এলাকা / ঠিকানা')}
            <Input aria-label={text('Area','এলাকা')} value={draft.area} onChange={event=>update({area:event.target.value})}/>
          </label>
        </div>
        <fieldset className="rounded-lg border border-border p-3">
          <legend className="px-1 text-xs font-semibold text-ink">{text('Relationships','সম্পর্কের ধরন')} {showHelper&&<span className="font-bn font-normal text-ink-500">সম্পর্ক নির্বাচন</span>}</legend>
          <div className="mt-1 grid grid-cols-2 gap-2 sm:grid-cols-4">
            {partyRoles.map(role=><label key={role} className="flex items-center gap-2 rounded-md border border-border px-2 py-2 text-xs hover:bg-ink-50">
              <input type="checkbox" checked={draft.roles.includes(role)} onChange={event=>toggleRole(role,event.target.checked)} className="size-4 accent-teal-600"/>
              {roleLabel(role)}
            </label>)}
          </div>
        </fieldset>
        <details className="rounded-lg border border-border p-3" data-testid="party-opening-section">
          <summary className="cursor-pointer text-xs font-semibold text-ink">{text('Opening balances (optional)','শুরুর জের (ঐচ্ছিক)')} {showHelper&&<span className="font-bn font-normal text-ink-500">প্রারম্ভিক জের</span>}</summary>
          <p className="mt-2 text-[11px] text-ink-500">{text('Each relationship has its own opening balance. This is not cash received or paid. Enter 0 to clear an existing balance.','প্রতিটি সম্পর্কের শুরুর জের আলাদা। এখানে কোনো টাকা নেওয়া বা দেওয়া হচ্ছে না। আগের জের মুছতে ০ লিখুন।')}</p>
          <div className="mt-3 space-y-3">
            {draft.roles.map(role=><div key={role} className="space-y-2 rounded-md bg-ink-50/60 p-3">
              <p className="text-xs font-semibold text-ink">{roleLabel(role)}</p>
              <div className="grid gap-2 sm:grid-cols-2">
                <label className="space-y-1 text-xs text-ink-700">{text('Opening amount (৳)','শুরুর জের (৳)')}
                  <Input aria-label={`${text('Opening amount','শুরুর জের')} ${roleLabel(role)}`} inputMode="decimal" placeholder={text('No opening balance','শুরুর জের নেই')}
                    value={opening(role).amount} onChange={e=>changeOpening(role,{amount:e.target.value})}/>
                </label>
                <label className="space-y-1 text-xs text-ink-700">{text('Direction','কোন দিকে জের')}
                  <AppSelect label={`${text('Opening direction','জেরের ধরন')} ${roleLabel(role)}`} value={opening(role).side}
                    onChange={v=>changeOpening(role,{side:v as 'debit'|'credit'})}
                    options={Object.entries(openingDirectionLabels(role)).map(([value,label])=>({value,label:directionLabel(label)}))}/>
                </label>
                <div className="space-y-1 text-xs text-ink-700"><span>{text('Opening date','শুরুর তারিখ')}</span>
                  <AppDatePicker label={`${text('Opening date','শুরুর তারিখ')} ${roleLabel(role)}`} value={opening(role).date}
                    onChange={v=>changeOpening(role,{date:v})}/>
                </div>
              </div>
            </div>)}
          </div>
        </details>
        {!!error&&<p role="alert" className="rounded-md bg-danger-bg px-3 py-2 text-xs text-danger">{error}</p>}
        <DialogFooter className="gap-2">
          <Button type="button" variant="outline" onClick={onClose}>{text('Cancel','বাতিল')}</Button>
          <Button
            type="submit"
            disabled={photoBusy}
            feedbackState={saveFeedbackState}
            workingLabel={text('Saving…','সংরক্ষণ হচ্ছে…')}
            successLabel={text('Saved','সংরক্ষিত')}
            errorLabel={text('Retry','আবার চেষ্টা করুন')}
            className="min-w-[118px]"
          >{text('Save party','পার্টির তথ্য রাখুন')}</Button>
        </DialogFooter>
      </form>
    </DialogContent>
  </Dialog>;
}
