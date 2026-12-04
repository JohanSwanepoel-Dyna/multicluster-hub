// Deep-link templates per environment type. Generic URL shapes with placeholders, no environment values.
// UNVERIFIED for per-entity links (VERIFIED.md): the environment home link is verified, these are best guesses.
export const managedLinks = {
  problem: '{ui_url}/#problems/problemdetails;pid={problem_id}',
  host: '{ui_url}/#newhosts/hostdetails;id={entity_id}',
  service: '{ui_url}/#services/servicedetails;id={entity_id}',
};

export const saasLinks = {
  problem: '{ui_url}/ui/apps/dynatrace.davis.problems/problem/{problem_id}',
  host: '{ui_url}/ui/apps/dynatrace.infraops/hosts/{entity_id}',
  service: '{ui_url}/ui/apps/dynatrace.services/explorer?detailsId={entity_id}',
};

export const linksFor = (type) => (type === 'managed' ? managedLinks : saasLinks);
