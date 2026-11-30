export type IntegrationMode = 'preview' | 'connected' | 'shererp';

export function readIntegrationMode(value: string | undefined): IntegrationMode {
  if (value === undefined || value === 'preview') return 'preview';
  if (value === 'connected') return 'connected';
  if (value === 'shererp') return 'shererp';
  throw new Error('Invalid HisabIQ integration mode configuration');
}
