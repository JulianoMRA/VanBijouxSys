import { describe, expect, it } from 'vitest'
import { feirasDaMaisRecente } from '../renderer/src/utils/ordem-das-feiras'

const feira = (id: number, date: string): { id: number; date: string } => ({ id, date })

describe('feirasDaMaisRecente', () => {
  it('should_put_the_most_recent_fair_first', () => {
    // O processo principal lista da mais antiga para a mais nova.
    const lista = [feira(1, '2026-03-14'), feira(2, '2026-07-05'), feira(3, '2026-09-27')]

    expect(feirasDaMaisRecente(lista).map((f) => f.id)).toEqual([3, 2, 1])
  })

  it('should_put_the_last_registered_first_when_two_fairs_share_the_day', () => {
    const lista = [feira(4, '2026-09-27'), feira(7, '2026-09-27'), feira(2, '2026-08-01')]

    expect(feirasDaMaisRecente(lista).map((f) => f.id)).toEqual([7, 4, 2])
  })

  it('should_keep_the_received_list_in_its_order', () => {
    const lista = [feira(1, '2026-03-14'), feira(2, '2026-07-05')]

    feirasDaMaisRecente(lista)

    expect(lista.map((f) => f.id)).toEqual([1, 2])
  })
})
