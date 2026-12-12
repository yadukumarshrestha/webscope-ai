/**
 * Map a Google Search Console property identifier to its hostname.
 * URL-prefix properties use their exact host. Domain properties use
 * Google's sc-domain:example.com notation.
 */
export function getSearchConsolePropertyHostname(propertyUrl: string): string | null {
  try {
    if (propertyUrl.startsWith("sc-domain:")) {
      const rawDomain = propertyUrl.slice("sc-domain:".length).trim();
      if (!rawDomain || rawDomain.includes("/") || rawDomain.includes(":")) return null;
      const domain = new URL(`https://${rawDomain}`).hostname.toLowerCase().replace(/\.$/, "");
      return domain.includes(".") ? domain : null;
    }

    const url = new URL(propertyUrl);
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) return null;
    const hostname = url.hostname.toLowerCase().replace(/\.$/, "");
    return hostname.includes(".") ? hostname : null;
  } catch {
    return null;
  }
}

/**
 * A URL-prefix property must exactly match the registered hostname.
 * A domain property may cover the exact host or one of its subdomains.
 */
export function isRelatedSearchConsoleProperty(siteHostname: string, propertyUrl: string): boolean {
  const propertyHostname = getSearchConsolePropertyHostname(propertyUrl);
  const site = siteHostname.toLowerCase().replace(/\.$/, "");
  if (!propertyHostname || !site) return false;

  if (propertyUrl.startsWith("sc-domain:")) {
    return propertyHostname === site || site.endsWith(`.${propertyHostname}`);
  }
  return propertyHostname === site;
}

export function isValidGscDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}
