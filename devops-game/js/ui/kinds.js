// Which side panels make sense for which ticket.
const M = { 'status-page': 'cloud', 'open-bucket': 'none', 'plan-destroys-db': 'none', 'stuck-rollout': 'kube' };
export const KIND_OF = id => M[id] ?? 'shop';
