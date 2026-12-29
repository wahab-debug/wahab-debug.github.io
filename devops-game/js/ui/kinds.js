// Which side panels make sense for which ticket.
const M = { 'status-page': 'cloud', 'open-bucket': 'none', 'plan-destroys-db': 'none', 'stuck-rollout': 'kube',
  'ssh-world': 'none', 'db-open': 'none', 'media-private': 'none', 'broken-code': 'none', 'replace-web': 'none', 'import-sg': 'none', 'state-rm': 'none',
  'image-typo': 'kube', 'no-endpoints': 'kube', 'probe-port': 'kube', 'pending-pods': 'kube' };
export const KIND_OF = id => M[id] ?? 'shop';
