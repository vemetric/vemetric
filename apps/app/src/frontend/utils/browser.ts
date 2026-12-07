const BROWSER_LABELS: Record<string, string> = {
  Twitter: 'X In-App',
};

export function getBrowserLabel(browserName: string) {
  return BROWSER_LABELS[browserName] ?? browserName;
}
