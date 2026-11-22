// ---------------------------------------------------------------------------
// Utilitários canônicos de data fixados em America/Sao_Paulo (BRT).
// Garante paridade exata entre servidor Vercel (TZ=UTC) e navegador do usuário,
// eliminando o deslocamento de +1 dia entre 21:00 e 23:59 BRT.
// ---------------------------------------------------------------------------

export const APP_TIMEZONE = 'America/Sao_Paulo';

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const brtFormatter = new Intl.DateTimeFormat('en-CA', {
  timeZone: APP_TIMEZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

/**
 * Retorna a data no formato ISO "YYYY-MM-DD" no fuso de Brasília (America/Sao_Paulo).
 */
export function getLocalISODate(date: Date = new Date()): string {
  return brtFormatter.format(date);
}

/**
 * Soma ou subtrai dias civis de uma data ISO "YYYY-MM-DD" de forma pura em UTC
 * (imune a horário de verão ou fuso do host).
 */
export function shiftISODate(isoDate: string, deltaDays: number): string {
  const [y, m, d] = isoDate.split('-').map(Number);
  const utc = new Date(Date.UTC(y, m - 1, d + deltaDays));
  const year = utc.getUTCFullYear();
  const month = String(utc.getUTCMonth() + 1).padStart(2, '0');
  const day = String(utc.getUTCDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

/**
 * Retorna a data de ontem no formato ISO "YYYY-MM-DD" em America/Sao_Paulo.
 */
export function getYesterdayLocalISODate(fromDate: Date = new Date()): string {
  return shiftISODate(getLocalISODate(fromDate), -1);
}

/**
 * Retorna a data de `days` dias atrás no formato ISO "YYYY-MM-DD" em America/Sao_Paulo.
 */
export function getDaysAgoLocalISODate(days: number, fromDate: Date = new Date()): string {
  return shiftISODate(getLocalISODate(fromDate), -days);
}

/**
 * Retorna a data inicial inclusiva para uma janela exata de N dias corridos
 * (ex.: janela de 14 dias = hoje - 13 .. hoje = exatamente 14 dias civis).
 */
export function getWindowStartISODate(windowDays: number, fromDate: Date = new Date()): string {
  const span = Math.max(1, Math.floor(windowDays));
  return getDaysAgoLocalISODate(span - 1, fromDate);
}

/**
 * Valida formato "YYYY-MM-DD" E existência real no calendário gregoriano
 * (rejeita ex.: "2026-02-31" ou "2026-13-01").
 */
export function isValidCalendarISODate(isoDate: string): boolean {
  if (!ISO_DATE_RE.test(isoDate)) return false;
  const [y, m, d] = isoDate.split('-').map(Number);
  if (y < 2000 || y > 2100 || m < 1 || m > 12 || d < 1 || d > 31) return false;
  const check = new Date(Date.UTC(y, m - 1, d));
  return (
    check.getUTCFullYear() === y &&
    check.getUTCMonth() === m - 1 &&
    check.getUTCDate() === d
  );
}

/**
 * Indica se a data ISO está estritamente no futuro em relação a hoje (BRT).
 */
export function isFutureISODate(isoDate: string, fromDate: Date = new Date()): boolean {
  return isoDate > getLocalISODate(fromDate);
}

/**
 * Verifica se uma data ISO ('YYYY-MM-DD') corresponde a hoje ou ontem em America/Sao_Paulo,
 * rejeitando datas futuras ou antigas.
 */
export function isRecentLocalISODate(isoDate: string, fromDate: Date = new Date()): boolean {
  const today = getLocalISODate(fromDate);
  const yesterday = getYesterdayLocalISODate(fromDate);
  return isoDate === today || isoDate === yesterday;
}
