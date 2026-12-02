import { SaasProvider } from './contexts/SaasContext';
import { ControlCenterShell } from './components/saas/ControlCenterShell';
import { LiveApprovalQueueCard } from './pages/saas/home/LiveApprovalQueueCard';

/** Isolated Magic Patterns admin workspace (preserves existing shell behavior). */
export function MagicSaasEntry() {
  return <SaasProvider staffId="tanvir"><ControlCenterShell /></SaasProvider>;
}

/** Live MVP Control Center Approval Panel backed by same-origin /api/platform/*. */
export function MagicSaasMvpApprovalPanel() {
  return <LiveApprovalQueueCard />;
}
