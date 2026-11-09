export function getLocalISODate(date = new Date()): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function getYesterdayLocalISODate(): string {
  const yesterday = new Date();
  yesterday.setDate(yesterday.getDate() - 1);
  return getLocalISODate(yesterday);
}

export function getDaysAgoLocalISODate(days: number, fromDate = new Date()): string {
  const d = new Date(fromDate);
  d.setDate(d.getDate() - days);
  return getLocalISODate(d);
}

/**
 * Verifica se uma data ISO ('YYYY-MM-DD') corresponde a hoje ou ontem no fuso local,
 * rejeitando datas futuras ou antigas.
 */
export function isRecentLocalISODate(isoDate: string): boolean {
  const today = getLocalISODate();
  const yesterday = getYesterdayLocalISODate();
  return isoDate === today || isoDate === yesterday;
}
