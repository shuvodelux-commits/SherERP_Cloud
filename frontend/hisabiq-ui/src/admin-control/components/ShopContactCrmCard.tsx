/**
 * M15-W2: Shop Contact & Quick CRM Outreach Card (Issue #1196).
 *
 * Displays owner contact details + 1-click Call (`tel:`), WhatsApp (`wa.me/88...`),
 * and SMS (`sms:`) actions. Clicking any outreach button automatically opens and focuses
 * the inline "Log Activity" box pre-selected to that channel (when operator has `crm.manage`).
 */
import { useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ExternalLink, Mail, MapPin, MessageCircle, MessageSquare, Phone, Send } from 'lucide-react';
import { Badge, Button, Field, Panel, Select } from '../AdminUi';
import { formatAdminDateTime } from '../adminApi';
import {
  CRM_OUTCOMES,
  CRM_STAGE_META,
  buildOutreachUrls,
  createCrmActivity,
  type CrmActivityOutcome,
  type CrmLeadStage,
  type ShopContactInfo,
} from '../crmApi';
import { adminToast as toast } from '../AdminToast';

export function ShopContactCrmCard({
  businessName,
  contact,
  canEditCrm,
  onLogged,
}: {
  readonly businessName: string;
  readonly contact?: ShopContactInfo;
  readonly canEditCrm: boolean;
  readonly onLogged?: () => Promise<void>;
}) {
  const navigate = useNavigate();
  const [logOpen, setLogOpen] = useState(false);
  const [channel, setChannel] = useState<'CALL' | 'WHATSAPP' | 'SMS' | 'NOTE'>('CALL');
  const [outcome, setOutcome] = useState<CrmActivityOutcome>('ANSWERED');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const noteRef = useRef<HTMLTextAreaElement>(null);

  const mobile = contact?.mobileKey || null;
  const whatsapp = contact?.whatsappNumber || mobile;
  const ownerName = contact?.ownerName || businessName;
  const defaultMsg = `Assalamu Alaikum ${ownerName}, checking in from HisabIQ regarding ${businessName}.`;
  const { callHref, whatsappHref, smsHref } = buildOutreachUrls({
    mobile,
    whatsappNumber: whatsapp,
    message: defaultMsg,
  });

  const stageLabel =
    contact?.crmStage && contact.crmStage in CRM_STAGE_META
      ? CRM_STAGE_META[contact.crmStage as CrmLeadStage].label
      : contact?.crmStage || null;

  const triggerOutreach = (ch: 'CALL' | 'WHATSAPP' | 'SMS') => {
    if (!canEditCrm || !contact?.crmLeadId) return;
    setChannel(ch);
    setOutcome(ch === 'CALL' ? 'ANSWERED' : 'SENT');
    setLogOpen(true);
    window.setTimeout(() => noteRef.current?.focus(), 40);
  };

  const onSubmitActivity = async () => {
    if (!contact?.crmLeadId) return;
    setBusy(true);
    try {
      const res = await createCrmActivity({
        leadId: contact.crmLeadId,
        channel,
        outcome,
        note: note.trim() || `${channel} outreach from Shop Detail`,
      });
      if (!res.ok) {
        toast.error(res.error || 'Could not log CRM activity');
        return;
      }
      toast.success('CRM activity logged.');
      setNote('');
      setLogOpen(false);
      await onLogged?.();
    } finally {
      setBusy(false);
    }
  };

  return (
    <div data-shop-contact-crm-card="">
      <Panel
        title="Owner Contact & CRM"
        subtitle="যোগাযোগ ও ফলো-আপ · 1-click Call, WhatsApp, SMS and CRM link"
        actions={
          <div className="flex flex-wrap items-center gap-1.5">
            {stageLabel && <Badge tone="teal">{stageLabel}</Badge>}
            {contact?.crmLeadId && (
              <Button
                onClick={() => navigate('/saas/crm', { state: { openLeadId: contact.crmLeadId } })}
                className="h-8 px-2.5 text-xs"
              >
                <ExternalLink className="size-3.5" aria-hidden="true" />
                Open CRM Lead
              </Button>
            )}
          </div>
        }
      >
        <div className="space-y-3 text-xs">
          <dl className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <div className="rounded-lg border border-ink-100 bg-ink-50/40 px-3 py-2">
              <dt className="text-[11px] text-ink-500">Owner / Contact</dt>
              <dd className="mt-0.5 font-medium text-ink">{ownerName || '—'}</dd>
            </div>
            <div className="rounded-lg border border-ink-100 bg-ink-50/40 px-3 py-2">
              <dt className="flex items-center gap-1 text-[11px] text-ink-500">
                <Mail className="size-3" aria-hidden="true" /> Gmail
              </dt>
              <dd className="mt-0.5 truncate font-medium text-ink">{contact?.gmail || '—'}</dd>
            </div>
            <div className="rounded-lg border border-ink-100 bg-ink-50/40 px-3 py-2">
              <dt className="flex items-center gap-1 text-[11px] text-ink-500">
                <Phone className="size-3" aria-hidden="true" /> Mobile / WhatsApp
              </dt>
              <dd className="mt-0.5 font-mono font-medium text-ink">{mobile || 'Not recorded'}</dd>
            </div>
            <div className="rounded-lg border border-ink-100 bg-ink-50/40 px-3 py-2">
              <dt className="flex items-center gap-1 text-[11px] text-ink-500">
                <MapPin className="size-3" aria-hidden="true" /> District / Last Contact
              </dt>
              <dd className="mt-0.5 text-ink">
                {contact?.district || '—'} ·{' '}
                {contact?.lastContactedAtMs
                  ? `${contact.lastContactChannel || 'Contacted'} ${formatAdminDateTime(contact.lastContactedAtMs)}`
                  : 'No touchpoint yet'}
              </dd>
            </div>
          </dl>

          <div className="flex flex-wrap items-center gap-2">
            {callHref ? (
              <a
                href={callHref}
                onClick={() => triggerOutreach('CALL')}
                className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-ink-200 bg-card px-3 text-xs font-medium text-ink transition-colors hover:bg-ink-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-500"
              >
                <Phone className="size-3.5 text-teal-600" aria-hidden="true" />
                Call
              </a>
            ) : (
              <span className="text-[11px] text-ink-400">No BD mobile on file</span>
            )}
            {whatsappHref && (
              <a
                href={whatsappHref}
                target="_blank"
                rel="noopener noreferrer"
                onClick={() => triggerOutreach('WHATSAPP')}
                className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-teal-600 px-3 text-xs font-medium text-white transition-colors hover:bg-teal-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-500"
              >
                <MessageCircle className="size-3.5" aria-hidden="true" />
                WhatsApp
              </a>
            )}
            {smsHref && (
              <a
                href={smsHref}
                onClick={() => triggerOutreach('SMS')}
                className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-ink-200 bg-card px-3 text-xs font-medium text-ink transition-colors hover:bg-ink-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-500"
              >
                <MessageSquare className="size-3.5 text-info" aria-hidden="true" />
                SMS
              </a>
            )}
            {canEditCrm && contact?.crmLeadId && (
              <Button
                kind="ghost"
                onClick={() => {
                  setLogOpen((v) => !v);
                  window.setTimeout(() => noteRef.current?.focus(), 40);
                }}
                className="h-8 px-2.5 text-xs"
              >
                {logOpen ? 'Hide Log Box' : '+ Quick Log'}
              </Button>
            )}
          </div>

          {logOpen && canEditCrm && contact?.crmLeadId && (
            <div className="space-y-2.5 rounded-lg border border-teal-200 bg-teal-50/40 p-3 dark:border-teal-800 dark:bg-teal-950/30">
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                <Field label="Channel">
                  <Select
                    value={channel}
                    onChange={(v) => setChannel(v as 'CALL' | 'WHATSAPP' | 'SMS' | 'NOTE')}
                    options={['CALL', 'WHATSAPP', 'SMS', 'NOTE']}
                  />
                </Field>
                <Field label="Outcome">
                  <Select
                    value={outcome}
                    onChange={(v) => setOutcome(v as CrmActivityOutcome)}
                    options={CRM_OUTCOMES.map((o) => ({ value: o.value, label: o.label }))}
                  />
                </Field>
              </div>
              <Field label="Touchpoint Note">
                <textarea
                  ref={noteRef}
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                  rows={2}
                  placeholder="Summary of call, WhatsApp reply, or follow-up note..."
                  className="w-full rounded-lg border border-input bg-card p-2 text-xs text-ink outline-none focus:border-teal-500 focus:ring-2 focus:ring-teal-500/20"
                />
              </Field>
              <div className="flex justify-end gap-2">
                <Button onClick={() => setLogOpen(false)} className="h-8 text-xs">
                  Cancel
                </Button>
                <Button
                  kind="primary"
                  disabled={busy}
                  onClick={() => void onSubmitActivity()}
                  className="h-8 text-xs"
                >
                  <Send className="size-3.5" aria-hidden="true" />
                  {busy ? 'Logging…' : 'Save Activity'}
                </Button>
              </div>
            </div>
          )}
        </div>
      </Panel>
    </div>
  );
}
