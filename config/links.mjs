// Deep-link templates per environment type. Generic URL shapes with placeholders, no environment values.
// Links marked UNVERIFIED are best guesses; the others were given as working URLs. Vulnerability links open the list, not one finding.
export const managedLinks = {
  problem: '{ui_url}/#problems/problemdetails;pid={problem_id}', // UNVERIFIED
  host: '{ui_url}/#newhosts/hostdetails;id={entity_id}', // UNVERIFIED
  service: '{ui_url}/ui/entity/{entity_id}?gtf=-2h&gf=all',
  synthetic: '{ui_url}/ui/http-monitor/{entity_id}?gtf=-2h&gf=all',
  security: '{ui_url}/ui/security/vulnerabilities?gtf=-2h&gf=all', // the environment's vulnerabilities list, not one finding
};

export const saasLinks = {
  problem: '{ui_url}/ui/apps/dynatrace.davis.problems/problem/{problem_id}', // UNVERIFIED
  host: '{ui_url}/ui/apps/dynatrace.infraops/explorer/Compute/Hosts?perspective=Health&sort=healthIndicators%3Adescending&fullPageId={entity_id}',
  service: '{ui_url}/ui/apps/dynatrace.services/explorer?detailsId={entity_id}', // UNVERIFIED
  // {gen3_id} is the Gen3 monitor id: the classic HTTP_CHECK-<hex> id with the prefix swapped to HTTP_MONITOR-. UNVERIFIED that the hex part matches.
  synthetic: '{ui_url}/ui/apps/dynatrace.synthetic/monitors?tf=now-2h%3Bnow&perspective=default&sort=healthIndicators%3Adescending&detailsId={gen3_id}&sidebarOpen=false',
  security: '{ui_url}/ui/apps/dynatrace.security.vulnerabilities/vulnerabilities?filter=&pageSize=20&pageIndex=0&sort=dynatraceSecurityScore%3Adesc&from=now-30m&to=now', // the list, not one finding
};

export const linksFor = (type) => (type === 'managed' ? managedLinks : saasLinks);
