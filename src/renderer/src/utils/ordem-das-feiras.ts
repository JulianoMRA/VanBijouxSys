/**
 * As feiras da mais recente para a mais antiga, pela data de início; no mesmo dia, a
 * cadastrada por último vem antes. O processo principal lista da mais antiga para a
 * mais nova, e no seletor da venda a feira que ela está lançando ficava no fim de uma
 * lista que só cresce. Feira futura já cadastrada fica acima da de hoje.
 */
export function feirasDaMaisRecente<T extends { id: number; date: string }>(feiras: T[]): T[] {
  return [...feiras].sort((a, b) => b.date.localeCompare(a.date) || b.id - a.id)
}
